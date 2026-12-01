import { staffNamedGuests } from './guests';
import { staffTerminationsPanel } from './contract-cancellations';
import { reservationsPanel } from './reservations';
import { when } from './format';
import { body, field, form, h, hidden, panel, rows, select } from './shared';
import { cancellationReason, actionChannel } from './booking-rules';
import { checkinMessage, checkinQueueScript, queuedCheckin } from './checkin-queue';

export function staffDeskPanel(s: any, personId: string, back: string) {
  const rights = new Set(s.staffPermissions ?? []), classes = rows(s,'classes').filter(c => !c.privatePersonId && c.status === 'published' && Date.parse(c.start) > Date.now());
  const identity = () => hidden('personId',personId)+hidden('requestId',crypto.randomUUID())+actionChannel();
  const picker = (name: string,label: string) => select(name,label,classes.map(c => [c.id,c.title+' · '+when(s,c.start,c.timeZone).replace(/<[^>]*>/g,'')]));
  const book = rights.has('booking') && classes.length ? form('booking.desk',back,identity()+picker('classId','Class')+select('pay','Funding',[['auto','Available pack or plan'],['unpaid','Unpaid visit']])+(rights.has('override')?field('override','Override reason','','text','maxlength="500"') : ''),'Book at desk') : '';
  const bookings = rows(s,'bookings').filter(b => b.personId === personId).map(b => {
    const c = classes.find(c => c.id === b.classId);if(!c)return '';
    const canQueue = b.canCheckIn && b.status === 'booked' && !b.checkedInAt && !b.attendance;
    const label = '<span>'+h(c.title)+' · '+when(s,c.start,c.timeZone)+' · <span data-checkin-current>'+h(b.status === 'booked' && b.checkedInAt ? 'Checked in' : b.status)+'</span>'+(canQueue ? checkinMessage : '')+'</span>';
    const cancel = rights.has('booking') && b.status !== 'cancelled' ? form('booking.cancel',back,identity()+hidden('id',b.id)+hidden('terms',b.cancelEffect?.key)+cancellationReason(s)+select('mode','Cancellation choice',[['late','Apply disclosed policy'],...(rights.has('fee-waiver')? [['early','Early cancel with waiver'] as [string,string]] : [])])+field('reason','Waiver reason','','text','maxlength="500"'),'Cancel booking','quiet') : '';
    const restore = rights.has('booking') && b.status === 'cancelled' ? form('booking.restore',back,identity()+hidden('id',b.id)+field('reason','Restore reason','','text','required maxlength="500"')+(rights.has('override')?field('override','Override reason') : ''),'Restore booking','quiet') : '';
    const checkin = canQueue ? queuedCheckin(s.actor.id,c.id,b.id,b.checkinVersion,back,'Check in member',hidden('personId',personId)+actionChannel()) : '';
    return '<article data-checkin-row data-staff-booking="'+h(b.id)+'"><details class="more"><summary>'+label+'</summary><div class="panel-body">'+cancel+restore+checkin+'</div></details></article>';
  }).join('');
  return staffTerminationsPanel(s,personId,back)+staffNamedGuests(s,personId,back+'#staff-guest-bookings')+(book || bookings ? panel('Bookings at the desk',body(book+bookings),{id:'staff-bookings',icon:'calendar'}) : '')+(rights.has('booking') ? reservationsPanel(s,personId,back) : '')+(rights.has('check-in') && bookings ? checkinQueueScript : '');
}
