import { humanOwner, insist, type Actor } from './domain/types'
import { assembleWaiverEvidence, renderWaiverCopy } from './waiver-evidence'
import { assembleAgreementEvidence, renderAgreementCopy } from './billing'

// Explicit custody allowlist: auth, provider configuration and work queues never enter this bundle.
const tables = [
  ['st_meta', 'id version', 'id'],
  ['st_people', 'id name email role active version erased_at', 'id'],
  ['st_records', 'id kind data version', 'id'],
  ['st_erasure_journal', 'identity_hash erased_at', 'identity_hash'],
  ['st_notice_deliveries', 'id source_kind source_id person_id booking_ids recipient subject body status provider provider_message_id code created_at attempted_at finished_at', 'id'],
  ['st_import_people_revisions', 'person_id revision', 'person_id'],
  ['ik_jobs', 'id destination namespace mapping_version principal_id fingerprint operation_key plan_json state checkpoint total fence error reversal_policy reversal_policy_hash reversal_cursor reversal_hash', 'id'],
  ['ik_original_sets', 'job_id version', 'job_id'],
  ['ik_originals', 'job_id kind original_key name sha256 size bytes', 'job_id kind original_key'],
  ['ik_d1_original_chunks', 'job_id kind original_key ordinal bytes', 'job_id kind original_key ordinal'],
  ['ik_d1_plan_chunks', 'job_id ordinal body', 'job_id ordinal'],
  ['ik_d1_creation_plans', 'job_id ordinal body released', 'job_id ordinal'],
  ['ik_sources', 'identity source_hash mapping_version effects_hash job_id', 'identity'],
  ['ik_provenance', 'id job_id ordinal effect_ordinal source_identity destination target_kind target_id reversed record_json', 'id'],
  ['ik_d1_history', 'id job_id ordinal effect_ordinal source_identity destination target_kind target_id reversed record_json successor_id', 'id'],
  ['ik_d1_entries', 'job_id ordinal source_identity owner_job_id effects_hash', 'job_id ordinal'],
  ['ik_batches', 'job_id action position end_position fence', 'job_id action position'],
  ['ik_d1_reversal_reports', 'job_id effect_id position record_json', 'job_id effect_id'],
  ['ik_d1_streams', 'id destination namespace mapping_version principal_id fingerprint operation_key total layout_hash state', 'id'],
  ['ik_d1_stream_pages', 'stream_id ordinal job_id total erased_records', 'stream_id ordinal'],
  ['ik_d1_erased_sources', 'destination identity', 'destination identity'],
  ['ik_d1_erased_targets', 'destination identity', 'destination identity'],
  ['ik_d1_retirements', 'id kind destination receipt_id retired_at', 'id kind'],
  ['ik_d1_erasure_journal', 'id destination recorded_at records_erased jobs_retired streams_retired stores_json', 'id'],
] as const

type Row = Record<string, unknown>

const relationships = [
  { from: 'st_records.data.personId', to: 'st_people.id', when: 'kind=payoutAccess or kind=payoutAccessEvent', note: 'Retained whole-merchant read approval and audit only; restored connection authority never travels.' },
  { from: 'st_records.data.classId', to: 'st_records.id', kind: 'class', when: 'kind=widgetClass' },
  { from: 'st_records.data.instructorId', to: 'st_people.id', when: 'kind=widgetInstructor' },
  { from: 'st_records.data.publicationId', to: 'st_records.id', when: 'kind=widgetPublicationEvent and publicationId names a public class or biography', note: 'Publication provenance only; restored public delivery and selections require new installation authority.' },
  { from: 'st_records.data.refreshId', to: 'st_records.id', kind: 'payoutRefresh', when: 'kind=cardBalanceObservation or kind=payoutObservation' },
  { from: 'st_records.data.invoiceId', to: 'st_records.id', kind: 'stripeInvoice', when: 'kind=cardBalanceObservation' },
  { from: 'st_records.data.paymentId', to: 'st_records.id', kind: 'payment', when: 'kind=cardBalanceObservation' },
  { from: 'st_records.data.providerTransactionId and providerPayoutId', to: 'Stripe TEST resources under accountId', when: 'kind=cardBalanceObservation or kind=payoutObservation', note: 'Observed references only; no bank deposit confirmation or execution authority.' },
  { from: 'st_records.data.transactions[].providerTransactionId and sourceId', to: 'Stripe TEST resources under accountId', when: 'kind=payoutObservation', note: 'Complete provider statement observations, including signed cents and provider times; native receipt coverage and bank confirmation remain separate.' },
  { from: 'st_records.data.packId', to: 'st_records.id', kind: 'pack', when: 'kind=stripeInvoice or kind=billingReconciliation or kind=billingException' },
  { from: 'st_records.data.invoiceId', to: 'st_records.id', kind: 'stripeInvoice', when: 'kind=stripeEvent or kind=billingReconciliation or kind=billingException or kind=payment with collection=stripe-test-checkout' },
  { from: 'st_records.data.paymentId', to: 'st_records.id', kind: 'payment', when: 'kind=stripeInvoice' },
  { from: 'st_records.data.chargeIds[]', to: 'st_records.id', kind: 'charge', when: 'kind=stripeInvoice or kind=payment with collection=stripe-test-checkout' },
  { from: 'st_records.data.accountId', to: 'Stripe merchant account', when: 'kind=stripeInvoice or kind=stripeEvent or kind=billingReconciliation or kind=billingException or kind=billingConnectionReview', note: 'Historical provider identity only. It grants no execution or reconnection authority.' },
  { from: 'st_records.data.providerSessionId and paymentIntentId and providerInvoiceId', to: 'Stripe test resources under accountId', when: 'kind=stripeInvoice', note: 'Retained provider references; reconciliation reads canonical account-scoped resources.' },
  { from: 'st_records.data.clientOfferId', to: 'st_records.id', kind: 'clientAppointmentOffer' },
  { from: 'st_records.data.sourceOfferId', to: 'st_records.id', when: 'kind=clientAppointmentOffer' },
  { from: 'st_records.data.reservationId', to: 'st_records.id', kind: 'appointmentReservation', when: 'kind=clientAppointmentOffer or kind=clientAppointmentPreview' },
  { from: 'st_records.data.deposit.paymentId', to: 'st_records.id', kind: 'payment', when: 'kind=appointmentReservation' },
  { from: 'manifest.documents.membershipAgreementFiles[].agreementId', to: 'st_records.id', kind: 'billingAgreement' },
  { from: 'manifest.documents.membershipAgreementFiles[].termsId', to: 'st_records.id', kind: 'recurringTerms' },
  { from: 'manifest.documents.membershipAgreementFiles[].mandateId', to: 'st_records.id', kind: 'paymentMandate' },
  { from: 'manifest.documents.membershipAgreementFiles[].personId', to: 'st_people.id' },
  { from: 'manifest.documents.membershipAgreementFiles[].signerPersonId', to: 'st_people.id' },
  { from: 'manifest.documents.membershipAgreementFiles[].sellingStaffId', to: 'opaque native actor ID', note: 'Historical attribution only; authentication identities and execution authority are excluded.' },
  { from: 'manifest.documents.membershipAgreementFiles[].path', to: 'files', note: 'UTF-8 contents keyed by the stable artifact path; bytes and SHA-256 cover those exact contents.' },
  { from: 'st_records.data.agreementId', to: 'st_records.id', kind: 'billingAgreement', when: 'kind=paymentMandate or kind=billingSetup or kind=storedPaymentMethod or kind=billingOperation or kind=billingConsentEvent' },
  { from: 'st_records.data.mandateId', to: 'st_records.id', kind: 'paymentMandate', when: 'kind=billingSetup or kind=storedPaymentMethod or kind=billingOperation or kind=billingConsentEvent' },
  { from: 'st_records.data.setupId', to: 'st_records.id', kind: 'billingSetup', when: 'kind=storedPaymentMethod or kind=billingOperation' },
  { from: 'st_records.data.methodId', to: 'st_records.id', kind: 'storedPaymentMethod', when: 'kind=paymentMandate or kind=billingSetup' },
  { from: 'manifest.documents.typedAffirmationFiles[].receiptId', to: 'st_records.id', kind: 'acknowledgement' },
  { from: 'manifest.documents.typedAffirmationFiles[].documentId', to: 'st_records.id', kind: 'waiver' },
  { from: 'manifest.documents.typedAffirmationFiles[].personId', to: 'st_people.id' },
  { from: 'manifest.documents.typedAffirmationFiles[].signerPersonId', to: 'st_people.id' },
  { from: 'manifest.documents.typedAffirmationFiles[].path', to: 'files', note: 'UTF-8 contents keyed by the stable artifact path; bytes and SHA-256 cover those exact contents.' },
  { from: 'st_records.data.rights.*.scopes[].memberIds[]', to: 'st_people.id', when: 'kind=staffAccess' },
  { from: 'st_records.data.rights.*.scopes[].locationIds[]', to: 'st_records.id', when: 'kind=staffAccess', note: 'The original location is studio; additional locations use their retained location record IDs.' },
  { from: 'st_records.data.reservationId', to: 'st_records.id', kind: 'appointmentReservation', when: 'kind=appointmentPreview' },
  { from: 'st_records.data.choices[].classId', to: 'st_records.id', kind: 'class', when: 'kind=attendancePlan' },
  { from: 'st_records.data.choices[].packId', to: 'st_records.id', kind: 'pack', when: 'kind=attendancePlan' },
  { from: 'st_records.data.visits[]', to: 'st_records.id', kind: 'booking', when: 'kind=attendancePlan' },
  { from: 'st_records.data.bookingId', to: 'st_records.id', kind: 'booking', when: 'kind=attendancePlan and status=accepted' },
  { from: 'st_records.data.offerId', to: 'st_records.id', kind: 'attendancePlan', when: 'kind=successTask and offerId is present' },
  { from: 'st_records.data.privatePersonId', to: 'st_people.id', when: 'kind=class' },
  { from: 'st_records.data.appointmentReservationId', to: 'st_records.id', kind: 'appointmentReservation' },
  { from: 'st_records.data.occurrences[].bookingId', to: 'st_records.id', kind: 'booking', when: 'kind=appointmentReservation' },
  { from: 'st_records.data.offerId', to: 'st_records.id', when: 'kind=appointmentReservation or kind=appointmentPreview' },
  { from: 'st_records.data.priceDisclosureId', to: 'st_records.id', kind: 'renewalDisclosure' },
  { from: 'st_records.data.currentPriceDisclosureId', to: 'st_records.id', kind: 'renewalDisclosure' },
  { from: 'st_records.data.giftCardId', to: 'st_records.id', kind: 'giftCard' },
  { from: 'st_records.data.promotionId', to: 'st_records.id', kind: 'promotion', when: 'kind=promotionUse' },
  { from: 'st_records.data.shiftId', to: 'st_records.id', kind: 'clockShift', when: 'kind=clockEvent or kind=clockCorrection or kind=clockApproval' },
  { from: 'st_records.data.approvalId', to: 'st_records.id', kind: 'clockApproval', when: 'kind=clockShift' },
  { from: 'st_records.data.approvedCorrectionId', to: 'st_records.id', kind: 'clockCorrection', when: 'kind=clockShift' },
  { from: 'st_records.data.pendingCorrectionId', to: 'st_records.id', kind: 'clockCorrection', when: 'kind=clockShift' },
  { from: 'st_records.data.skuId', to: 'st_records.id', kind: 'sku', when: 'kind=stockReceipt or kind=stockMovement or kind=retailSale or kind=retailReturn or kind=retailCommissionRule or kind=retailCommission' },
  { from: 'st_records.data.supplierId', to: 'st_records.id', kind: 'supplier', when: 'kind=sku or kind=stockReceipt' },
  { from: 'st_records.data.saleId', to: 'st_records.id', kind: 'retailSale', when: 'kind=retailReturn' },
  { from: 'st_records.data.sessionId', to: 'st_records.id', kind: 'drawerSession', when: 'kind=drawerEntry or kind=drawerAdjustment or kind=retailSale or kind=retailReturn or payment with cartLines' },
  { from: 'st_records.data.cartPaymentId', to: 'st_records.id', kind: 'payment', when: 'kind=pack' },
  { from: 'st_records.data.sourceId', to: 'st_records.id', kind: 'payment', when: 'kind=drawerEntry for a mixed desk cart' },
  { from: 'st_records.data.cartLines[].bookingId', to: 'st_records.id', kind: 'booking', when: 'kind=payment' },
  { from: 'st_records.data.cartLines[].classId', to: 'st_records.id', kind: 'class', when: 'kind=payment' },
  { from: 'st_records.data.cartLines[].packId', to: 'st_records.id', kind: 'pack', when: 'kind=payment' },
  { from: 'st_records.data.cartLines[].chargeId', to: 'st_records.id', kind: 'charge', when: 'kind=payment' },
  { from: 'st_records.data.cartLines[].skuId', to: 'st_records.id', kind: 'sku', when: 'kind=payment' },
  { from: 'st_records.data.cartLines[].catalogVersionId', to: 'st_records.id', kind: 'productCatalogVersion', when: 'kind=payment' },
  { from: 'st_records.data.cartLines[].retailSaleId', to: 'st_records.id', kind: 'retailSale', when: 'kind=payment' },
  { from: 'st_records.data.retailSaleId', to: 'st_records.id', kind: 'retailSale' },
  { from: 'st_records.data.retailReturnId', to: 'st_records.id', kind: 'retailReturn' },
  { from: 'st_records.data.commissionRuleId', to: 'st_records.id', kind: 'retailCommissionRule', when: 'kind=retailCommission' },
  { from: 'st_records.data.staffId', to: 'st_people.id', when: 'kind=retailCommission' },
  { from: 'st_records.data.paymentId', to: 'st_records.id', kind: 'payment', when: 'kind=retailSale or kind=retailReturn' },
  { from: 'st_records.data.chargeId', to: 'st_records.id', kind: 'charge', when: 'kind=retailSale or kind=retailReturn' },
  { from: 'st_records.data.formId', to: 'st_records.id', kind: 'intakeForm', when: 'kind=intakeResponse' },
  { from: 'st_records.data.seriesId', to: 'st_records.id', kind: 'intakeSeries', when: 'kind=intakeForm or kind=intakeResponse' },
  { from: 'st_records.data.currentFormId', to: 'st_records.id', kind: 'intakeForm', when: 'kind=intakeSeries' },
  { from: 'st_records.data.planId', to: 'st_records.id', kind: 'familyTuition', when: 'kind=familyBillPreview or kind=familyInvoice or kind=familyTuitionWithdrawal' },
  { from: 'st_records.data.familyInvoiceId', to: 'st_records.id', kind: 'familyInvoice' },
  { from: 'st_records.data.rows[].personId', to: 'st_people.id', when: 'kind=familyTuition or kind=familyBillPreview or kind=familyInvoice' },
  { from: 'st_records.data.rows[].packId', to: 'st_records.id', kind: 'pack', when: 'kind=familyInvoice' },
  { from: 'st_records.data.rows[].chargeId', to: 'st_records.id', kind: 'charge', when: 'kind=familyInvoice' },
  { from: 'st_records.data.sourceId', to: 'st_people.id', when: 'kind=memberMerge or kind=memberMergePreview' },
  { from: 'st_records.data.targetId', to: 'st_people.id', when: 'kind=memberMerge or kind=memberMergePreview' },
  { from: 'st_records.data.sequenceId', to: 'st_records.id', kind: 'renewalSequence', when: 'kind=marketingMessage or kind=memberMessage' },
  { from: 'st_records.data.marketingMessageId', to: 'st_records.id', kind: 'marketingMessage', when: 'kind=memberMessage' },
  { from: 'st_records.data.attendancePlanId', to: 'st_records.id', kind: 'attendancePlan', when: 'kind=memberMessage and attendancePlanId is present' },
  { from: 'st_records.data.emptyPlaceOfferId', to: 'st_records.id', kind: 'emptyPlaceOffer', when: 'kind=memberMessage' },
  { from: 'st_records.data.campaignId', to: 'st_records.id', kind: 'emptyPlaceCampaign', when: 'kind=emptyPlaceOffer' },
  { from: 'st_records.data.audience[].personId', to: 'st_people.id', when: 'kind=emptyPlaceCampaign' },
  { from: 'st_records.data.inReplyTo', to: 'st_records.id', kind: 'memberMessage', when: 'kind=memberMessage' },
  { from: 'st_records.data.inquiry.responseId', to: 'st_records.id', kind: 'memberMessage', when: 'kind=memberMessage' },
  { from: 'st_records.data.inquiry.classId', to: 'st_records.id', kind: 'class', when: 'kind=memberMessage and inquiry.topic=class-time' },
  { from: 'st_records.data.inquiry.draft.sources.id or st_records.data.citations.id', to: 'st_records.id', kind: 'class', when: 'kind=memberMessage and source kind=class' },
  { from: 'st_records.data.inquiry.draft.sources.packs[].id or st_records.data.citations.packs[].id', to: 'st_records.id', kind: 'pack', when: 'kind=memberMessage and source kind=credits' },
  { from: 'st_records.data.versionId', to: 'st_records.id', kind: 'productCatalogVersion', when: 'kind=productCatalog' },
  { from: 'st_records.data.productId', to: 'st_records.id', kind: 'productCatalog', when: 'kind=productCatalogVersion' },
  { from: 'st_records.data.catalogVersion.id', to: 'st_records.id', kind: 'productCatalogVersion', when: 'kind=pack or kind=draft' },
  { from: 'st_records.data.catalogVersionId', to: 'st_records.id', kind: 'productCatalogVersion', when: 'kind=charge' },
  { from: 'st_records.data.introSaleId', to: 'st_records.id', kind: 'introSale' },
  { from: 'st_records.data.introOfferId', to: 'st_records.id', kind: 'introOffer' },
  { from: 'st_records.data.offerId', to: 'st_records.id', kind: 'introOffer', when: 'kind=introPreview or kind=introSale' },
  { from: 'st_records.data.previewId', to: 'st_records.id', kind: 'introPreview', when: 'kind=introSale' },
  { from: 'st_records.data.otherPersonId', to: 'st_people.id', when: 'kind=introIdentityLink' },
  { from: 'st_records.data.recurringTermsId', to: 'st_records.id', kind: 'recurringTerms' },
  { from: 'st_records.data.invoiceId', to: 'st_records.id', kind: 'recurringInvoice', when: 'kind=pack or kind=charge' },
  { from: 'st_records.data.recurringInvoiceId', to: 'st_records.id', kind: 'recurringInvoice', when: 'kind=payment or kind=draft' },
  { from: 'st_records.data.previousPackId', to: 'st_records.id', kind: 'pack', when: 'kind=recurringInvoice' },
  { from: 'st_records.data.reasonCatalogId', to: 'st_records.id', kind: 'terminationReason', when: 'kind=contractCancellation' },
  { from: 'st_records.data.cancellationId', to: 'st_records.id', kind: 'contractCancellation' },
  { from: 'st_records.data.termsId', to: 'st_records.id', kind: 'recurringTerms' },
  { from: 'st_records.data.delegateId', to: 'st_people.id' },
  { from: 'st_records.data.paymentId', to: 'st_records.id', kind: 'payment', when: 'kind=contractPrepayment' },
  { from: 'st_records.data.freezeId', to: 'st_records.id', kind: 'freeze' },
  { from: 'st_records.data.freezeTypeId', to: 'st_records.id', kind: 'freezeType' },
  { from: 'st_records.data.freezeRequestId', to: 'st_records.id', kind: 'freezeRequest' },
  { from: 'st_records.data.guestPackId', to: 'st_records.id', kind: 'pack' },
  { from: 'st_records.data.sponsorId', to: 'st_people.id' },
  { from: 'st_records.data.payerId', to: 'st_people.id' },
  { from: 'st_records.data.guardianId', to: 'st_people.id' },
  { from: 'st_records.data.originalBookingId', to: 'st_records.id', kind: 'booking' },
  { from: 'st_records.data.makeupCreditId', to: 'st_records.id', kind: 'makeupCredit' },
  { from: 'st_records.data.absenceId', to: 'st_records.id', kind: 'absence' },
  { from: 'st_records.data.leadId', to: 'st_records.id', kind: 'lead', when: 'kind=renewalFollowup' },
  { from: 'st_records.data.reservationId', to: 'st_records.id', kind: 'reservation', when: 'kind=booking or kind=reservationPreview' },
  { from: 'st_records.data.outcomes[].bookingId', to: 'st_records.id', kind: 'booking', when: 'kind=reservation' },
  { from: 'st_records.data.parentActionId', to: 'st_records.id', kind: 'staffAction', when: 'kind=bookingAction' },
  { from: 'st_records.data.chargeId', to: 'st_records.id', kind: 'charge', when: 'kind=payment or kind=recurringInvoice or kind=contractPrepayment' },
  { from: 'st_records.data.reversesChargeId', to: 'st_records.id', kind: 'charge', when: 'kind=charge' },
  { from: 'st_records.data.packId', to: 'st_records.id', kind: 'pack', when: 'kind=planChange or kind=planChangeRequest' },
  { from: 'st_records.data.planRequestId', to: 'st_records.id', kind: 'planChangeRequest', when: 'kind=planChange' },
  { from: 'st_records.data.planChangeId', to: 'st_records.id', kind: 'planChange', when: 'kind=charge or kind=planChangeRequest' },
  { from: 'st_records.data.renewedFromPackId', to: 'st_records.id', kind: 'pack', when: 'kind=pack' },
  { from: 'st_records.data.requestId', to: 'st_records.id', kind: 'substitutionRequest', when: 'kind=substitutionDraft or kind=substitutionInvitation' },
  { from: 'st_records.data.invitationId', to: 'st_records.id', kind: 'substitutionInvitation', when: 'kind=substitutionRequest or kind=substitutionDraft' },
  { from: 'st_records.data.offeredClass.id', to: 'st_records.id', kind: 'class', when: 'kind=substitutionInvitation' },
  { from: 'st_records.data.substitution.id', to: 'st_records.id', kind: 'substitutionDraft', when: 'kind=class' },
  { from: 'st_records.data.originalInstructorId', to: 'st_people.id', when: 'kind=substitutionRequest' },
  { from: 'st_records.data.leadId', to: 'st_records.id', kind: 'lead', when: 'kind=leadEvent, kind=guestLeadSource or reviewed kind=leadCapture' },
  { from: 'st_records.data.referrerId', to: 'st_people.id' },
  { from: 'st_records.data.ruleId', to: 'st_records.id', kind: 'milestone', when: 'kind=recognition or kind=milestoneRevision' },
  { from: 'st_records.data.sourceBookingIds[]', to: 'st_records.id', kind: 'booking', when: 'kind=recognition' },
  { from: 'st_records.data.ruleId', to: 'st_records.id', kind: 'payRule', when: 'kind=payAdjustment' },
  { from: 'st_records.data.attendedBookingIds[]', to: 'st_records.id', kind: 'booking', when: 'kind=payAdjustment' },
  { from: 'st_records.data.seriesId', to: 'st_records.id', kind: 'series' },
  { from: 'st_records.data.seriesChangeId', to: 'st_records.id', kind: 'draft' },
  { from: 'st_records.data.classIds[]', to: 'st_records.id', kind: 'class' },
  { from: 'st_records.data.closureId', to: 'st_records.id', kind: 'closure' },
  { from: 'st_records.data.closureIds[]', to: 'st_records.id', kind: 'closure' },
  { from: 'st_records.data.personId', to: 'st_people.id' },
  { from: 'st_records.data.instructorId', to: 'st_people.id' },
  { from: 'st_records.data.classId', to: 'st_records.id', kind: 'class' },
  { from: 'st_records.data.packId', to: 'st_records.id', kind: 'pack' },
  { from: 'st_records.data.bookingId', to: 'st_records.id', kind: 'booking' },
  { from: 'st_records.data.draftId', to: 'st_records.id', kind: 'draft' },
  { from: 'st_records.data.waiverId', to: 'st_records.id', kind: 'waiver' },
  { from: 'st_records.data.classes[].instructorId', to: 'st_people.id' },
  { from: 'st_records.data.reservations[].bookingId', to: 'st_records.id', kind: 'booking' },
  { from: 'st_import_people_revisions.person_id', to: 'st_people.id' },
  { from: 'st_notice_deliveries.person_id', to: 'st_people.id' },
  { from: 'st_records.data.ruleId', to: 'st_records.id', kind: 'classReminderRule', when: 'kind=classReminder or kind=classReminderRuleEvent' },
  { from: 'st_records.data.taskId', to: 'st_records.id', kind: 'reminderTask', when: 'kind=reminderTaskEvent' },
  { from: 'st_records.data.reminderId', to: 'st_records.id', kind: 'classReminder' },
  { from: 'st_records.data.deliveryId', to: 'st_notice_deliveries.id', when: 'kind=classReminder or kind=reminderTask' },
  { from: 'st_notice_deliveries.source_id', to: 'st_records.id', kind: 'classReminder', when: 'source_kind=reminder' },
  { from: 'st_notice_deliveries.source_id', to: 'st_records.id', kind: 'closure', when: 'source_kind=closure' },
  { from: 'st_notice_deliveries.source_id', to: 'st_records.id', kind: 'booking', when: 'source_kind=booking or source_kind=confirmation' },
  { from: 'st_notice_deliveries.source_id', to: 'st_records.id', kind: 'bookingAction', when: 'source_kind=booking_action' },
  { from: 'import tables.job_id', to: 'ik_jobs.id' },
  { from: 'ik_d1_entries.owner_job_id', to: 'ik_jobs.id' },
  { from: 'ik_d1_stream_pages.stream_id', to: 'ik_d1_streams.id' },
  { from: 'ik_provenance.target_id', to: 'st_people.id', when: "destination=strap:members and target_kind=member" },
  { from: 'ik_provenance.source_identity', to: 'ik_sources.identity', note: 'Historical or reversed sources may no longer be active.' },
  { from: 'ik_d1_history.successor_id', to: 'ik_provenance.id', note: 'Historical chain; successor may itself have moved to history.' },
  { from: 'ik_d1_retirements.receipt_id', to: 'ik_d1_erasure_journal.id' },
]

// Every cell is a JSON value before RFC 4180 escaping: null, empty text, zero,
// booleans, embedded newlines and arbitrary structured values stay distinct.
function csv(columns: readonly string[], rows: Row[]): string {
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`
  return [columns.map(quote).join(','), ...rows.map(row => columns.map(column => {
    insist(Object.hasOwn(row, column), 'exit_export_missing_column', 500)
    return quote(JSON.stringify(row[column]))
  }).join(','))].join('\r\n') + '\r\n'
}

function select(table: string, fields: string, primaryKey: string): string {
  // SQLite JSON preserves text containing NUL through the D1 text transport.
  const entries = fields.split(' ').map(column => {
    const value = column === 'bytes'
      ? "CASE WHEN bytes IS NULL THEN NULL ELSE json_object('encoding','hex','storageType',typeof(bytes),'hex',hex(bytes)) END"
      : `"${column}"`
    return `'${column}',${value}`
  })
  const order = primaryKey.split(' ').map(column => `"${column}"`).join(',')
  return `SELECT json_object(${entries.join(',')}) AS exported_row FROM "${table}" ORDER BY ${order}`
}

/** JSON and readable copies share one byte-level integrity convention. */
async function documentArtifacts(path: string,evidence: unknown,html: string,provenance: Row) {
  return Promise.all([['json','application/json',JSON.stringify(evidence,null,2)+'\n'],['html','text/html',html]].map(async([extension,mediaType,content])=>{
    const bytes=new TextEncoder().encode(content);
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    return {content,manifest:{...provenance,path:`${path}.${extension}`,mediaType,encoding:'UTF-8',bytes:bytes.length,sha256}};
  }));
}

/** Called only after the HTTP transport authenticates the native session.
 * This function independently rejects agents and rechecks current owner authority
 * in the same read transaction as the exported data. It performs no writes. */
export async function exitExport(db: D1Database, who: Actor): Promise<Response> {
  humanOwner(who)
  const results = await db.batch<{ exported_row: string }>([
    db.prepare("SELECT id FROM oa_operators WHERE id=? AND email=? AND role='owner' AND status='active'").bind(who.id, who.email),
    ...tables.map(([table, fields, key]) => db.prepare(select(table, fields, key))),
  ])
  insist(results[0].results.length === 1, 'owner_required', 403)
  const data: Record<string, Row[]> = {}
  const csvFiles: Record<string, string> = {}
  const schema = tables.map(([name, fields, key], index) => {
    insist(results[index + 1].success, 'exit_export_read_failed', 500)
    const rows = results[index + 1].results.map(row => JSON.parse(String(row.exported_row)) as Row)
    data[name] = rows
    const columns = fields.split(' ')
    csvFiles[`${name}.csv`] = csv(columns, rows)
    return { name, columns, primaryKey: key.split(' '), rows: rows.length,
      order: 'primary key',
      jsonColumns: columns.filter(column => column === 'data' || column.endsWith('_json') || column === 'body'),
      binaryColumns: columns.filter(column => column === 'bytes') }
  })
  const kinds: Record<string, number> = {}
  for (const row of data.st_records) kinds[String(row.kind)] = (kinds[String(row.kind)] ?? 0) + 1
  const records=new Map(data.st_records.map(row=>[String(row.id),{kind:row.kind,data:JSON.parse(String(row.data))}]));
  const waiverArtifacts=(await Promise.all([...records.values()].filter(row=>row.kind==='acknowledgement' && row.data.signature?.method==='typed-affirmation').map(async({data:receipt})=>{
    const document=records.get(receipt.waiverId);
    insist(document?.kind==='waiver' && receipt.personId && receipt.actorId && receipt.signature.signerPersonId,'exit_export_incomplete_waiver_evidence',500);
    const evidence=assembleWaiverEvidence(receipt,document.data);
    return documentArtifacts(`./documents/waivers/${encodeURIComponent(receipt.id)}`,evidence,renderWaiverCopy(evidence),{receiptId:receipt.id,documentId:receipt.waiverId,personId:receipt.personId,signerPersonId:receipt.signature.signerPersonId});
  }))).flat();
  const mandates=new Map([...records.values()].filter(row=>row.kind==='paymentMandate').map(row=>[row.data.agreementId,row.data]));
  const agreementArtifacts=(await Promise.all([...records.values()].filter(row=>row.kind==='billingAgreement' && row.data.signature?.method==='typed-affirmation').map(async({data:agreement})=>{
    const mandate=mandates.get(agreement.id);
    insist(mandate && mandate.personId===agreement.personId && mandate.termsId===agreement.termsId && agreement.signature.signerPersonId && agreement.sellingStaffId,'exit_export_incomplete_billing_evidence',500);
    const evidence=assembleAgreementEvidence(agreement,mandate);
    return documentArtifacts(`./documents/membership-agreements/${encodeURIComponent(agreement.id)}`,evidence,renderAgreementCopy(evidence),{agreementId:agreement.id,termsId:agreement.termsId,mandateId:mandate.id,personId:agreement.personId,signerPersonId:agreement.signature.signerPersonId,sellingStaffId:agreement.sellingStaffId});
  }))).flat();
  const artifacts=[...waiverArtifacts,...agreementArtifacts];
  const bundle = {
    manifest: {
      format: 'strap-exit', version: 1, generatedAt: new Date().toISOString(),
      product: 'studio/strap', schema, relationships, recordKinds: kinds,
      csv: { encoding: 'UTF-8', recordSeparator: 'CRLF', cellEncoding: 'JSON value inside RFC 4180 quoted field', headerEncoding: 'plain column name' },
      provenance: { jobs: 'ik_jobs', originals: 'ik_originals', originalChunks: 'ik_d1_original_chunks',
        sourceIdentities: 'ik_sources', effects: 'ik_provenance', history: 'ik_d1_history', batches: 'ik_batches' },
      actorReferences: 'Operator IDs in approval, creation, check-in and import provenance are opaque attribution only; no native auth identities are exported. Member-record grants travel as attributed studio data only and grant no authority to an independent receiver.',
      documents: { typedAffirmations: 'st_records kind=acknowledgement data.signature retains exact text, SHA-256, signer, authority and tablet provenance; not a legal-enforceability or payment-authorization claim', waiverTexts: 'st_records kind=waiver', acknowledgements: 'st_records kind=acknowledgement',
        typedAffirmationFiles: waiverArtifacts.map(file=>file.manifest),
        membershipAgreementFiles: agreementArtifacts.map(file=>file.manifest),
        signedWaivers: { status: 'not_implemented', meaning: 'Full legally executed waivers remain unproved. Portable typed-affirmation copies are separately inventoried and make no legal-enforceability or payment-authorization claim.', files: [] }, media: { status: 'not_implemented', files: [] },
        acknowledgementMeaning: 'Receipt of an exact waiver version; not a signature or signed waiver.' },
      providers: { connections: [], status: 'Historical provider records travel as data only. Stripe Tax and payment method execution require reviewed owner reconnection; installation-local connection tables are excluded. Retained provider and method IDs are historical references, never execution authority.',
        receiver: 'Import records as data only. Configure and review any receiver billing or delivery connections separately before enabling outbound work.' },
      excluded: ['native authentication tables', 'sessions', 'sign-in links', 'agent keys', 'integration keys with their subscriptions and request logs', 'kiosk device tokens', 'secrets and provider credentials',
        'development outbox', 'import leases and transient staging/coordination tables'],
      recovery: 'Portable data for an independent receiver; native rer export/import remains a separate archive and guarded restore workflow.',
    },
    tables: data,
    csv: csvFiles,
    files: Object.fromEntries(artifacts.map(file=>[file.manifest.path,file.content])),
  }
  return new Response(JSON.stringify(bundle, null, 2) + '\n', { headers: {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': 'attachment; filename="strap-exit.json"',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex, nofollow',
  } })
}
