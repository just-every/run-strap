import { STAFF_RIGHTS, STAFF_ROLES, type StaffAccess } from '../domain/staff-rights';
import { body, field, form, h, hidden, panel, rows, select } from './shared';

export function staffRightsPanel(s: any) {
  const members = rows(s,'people').filter(p => p.active && p.email), places = rows(s,'locations');
  const scopeNames = (ids: string[], records: {id: string; name: string}[], missing: string) =>
    ids.map(id => records.find(row => row.id === id)?.name ?? missing).join(', ') || 'None';
  const grants = (rows(s,'staffAccessGrants') as StaffAccess[]).map(g => {
    const rights = g.enabled ? STAFF_RIGHTS.map(right => {
      const grant = g.rights[right];
      if (!grant?.enabled) return '';
      const scopes = grant.scopes.map(scope => `<li>Members: ${h(scopeNames(scope.memberIds, members, 'Unavailable member'))}. Locations: ${h(scopeNames(scope.locationIds, places, 'Unavailable location'))}.${scope.doors.includes('all') ? '' : ` Workflows: ${h(scope.doors.join(', '))}.`}</li>`).join('');
      return `<li><strong>${h(right.replaceAll('-', ' '))}</strong>${grant.canCreate ? ' · May create member profiles' : ''}${scopes ? `<ul>${scopes}</ul>` : '<p>No scope assigned.</p>'}</li>`;
    }).join('') : '';
    return `<li><strong>${h(members.find(p => p.id === g.personId)?.name ?? 'Inactive staff')}</strong> · ${h(g.role.replaceAll('-', ' '))} · ${g.enabled ? 'Active' : 'Revoked'}${rights ? `<ul>${rights}</ul>` : '<p>No rights granted.</p>'}</li>`;
  }).join('');
  const fields = select('personId','Staff identity',members.map(p => [p.id,p.name+' · '+p.email]))
    + select('role','Staff role',STAFF_ROLES.map(role => [role,role.replace('-',' ')]))
    + select('enabled','Staff access',[['true','Enable selected rights'],['false','Revoke staff access']])
    + '<fieldset><legend>Named rights</legend>'+STAFF_RIGHTS.filter(right => right !== 'privacy').map(right => `<label class="check"><input type="checkbox" name="right_${h(right)}" value="true"> ${h(right.replaceAll('-',' '))}</label>`).join('')+'</fieldset>'
    + '<fieldset><legend>Permitted members</legend>'+members.filter(p => p.role === 'member').map(p => `<label class="check"><input type="checkbox" name="member_${h(p.id)}" value="true"> ${h(p.name)}</label>`).join('')+'</fieldset>'
    + '<fieldset><legend>Permitted locations</legend>'+places.map(l => `<label class="check"><input type="checkbox" name="location_${h(l.id)}" value="true"> ${h(l.name)}</label>`).join('')+'</fieldset>'
    + select('canCreate','May create member profiles',[['false','No'],['true','Yes']])
    + field('reason','Reason for access change');
  return panel('Staff rights',body('<p>For front desk, manager and finance, use an active Member identity from People. Instructors use an Instructor identity. Select the rights and the members and locations they apply to. Saving replaces the person’s previous grants immediately. Ask them to sign in again and verify a second factor.</p>'+(grants?'<ul>'+grants+'</ul>':'')+form('staff.access.grant','/app/security',fields,'Save staff rights')),{id:'staff-rights',icon:'key'});
}
