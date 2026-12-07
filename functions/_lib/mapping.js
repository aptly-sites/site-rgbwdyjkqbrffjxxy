import { fileFields, groups, steps, visibleGroups } from '../../schema.mjs';

/*
 * Translation between the onboarding form and the two Aptly boards. Everything here is pure, so it is
 * tested without a network. The select mappings were approved with RedSail: the form asks yes / no /
 * unknown questions and the boards use staff-facing statuses.
 */

const alarmOff = { Yes: 'Confirmed', No: 'To confirm', Unknown: 'To confirm' };
const approvalRequired = { Unknown: 'Unsure' };
const approvalStatus = { Yes: 'Obtained', No: 'Not started', Pending: 'Pending', Unknown: 'Needs help' };
const invert = map => Object.fromEntries(Object.entries(map).map(([form, board]) => [board, form]));
const alarmOffBack = { Confirmed: 'Yes' };
export const selectMappings = { inspectionAlarmOff: alarmOff, propertyAssociationApprovalRequired: approvalRequired, propertyAssociationApprovalStatus: approvalStatus };
const approvalStatusBack = invert(approvalStatus);

export const stages = {
  propertyOpen: ['Awaiting property information', 'Corrections needed'],
  propertyListed: ['Awaiting property information', 'Corrections needed', 'Ready for review'],
  ownerOpen: ['Awaiting owner information', 'Corrections needed'],
  review: 'Ready for review',
};

const filled = value => value !== undefined && value !== null && value !== '';
const text = value => (typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value));

export function splitName(full) {
  const parts = text(full).trim().split(/\s+/).filter(Boolean);
  return { firstname: parts[0] || '', lastname: parts.slice(1).join(' ') };
}

export const contactName = contact => text(contact?.fullName || contact?.fullname || [contact?.firstname, contact?.lastname].filter(Boolean).join(' ')).trim();
export const contactEmail = contact => text([].concat(contact?.email ?? [])[0]);
export const contactPhone = contact => text([].concat(contact?.phone ?? [])[0]?.number);

export function addressFrom(answers, prefix) {
  const result = {
    street: answers[prefix + 'Street'] || '',
    unit: answers[prefix + 'Unit'] || '',
    city: answers[prefix + 'City'] || '',
    state: answers[prefix + 'State'] || '',
    zip: answers[prefix + 'Zip'] || '',
  };
  return Object.values(result).some(Boolean) ? result : null;
}

export function addressAnswers(address, prefix) {
  return {
    [prefix + 'Street']: text(address?.street), [prefix + 'Unit']: text(address?.unit),
    [prefix + 'City']: text(address?.city), [prefix + 'State']: text(address?.state), [prefix + 'Zip']: text(address?.zip),
  };
}

const personIds = value => [].concat(value ?? []).map(person => person?._id).filter(Boolean);
export { personIds };

/** Owner documents RedSail still needs, read from the owner card. Staff own these fields. */
export function pendingDocuments(owner) {
  return [['w9', 'W-9'], ['r5', 'R5']]
    .filter(([key]) => owner[key + 'Applicability'] === 'Required' && owner[key + 'ReviewStatus'] !== 'Accepted' && owner[key + 'ExistingCopy'] !== 'On file')
    .map(([, label]) => ({ label }));
}

/** The shape the form (and schema.mjs) works with. `relationship` is 'new' only while the owner may still edit. */
export function buildEngagement({ owner, property, contact, ownerEditable }) {
  return {
    id: property._id,
    signedBefore1978: property.propertyBefore1978 || null,
    owner: {
      id: owner._id,
      relationship: ownerEditable ? 'new' : 'existing',
      legalName: text(owner.ownerLegalName),
      mailing: addressAnswers(owner.ownerMailingAddress, 'mailing'),
      contact: { name: contactName(contact), email: contactEmail(contact), phone: contactPhone(contact) },
    },
    property: addressAnswers(property.propertyAddress, 'property'),
  };
}

// Fields in a `when` group are hidden until answered, so read every field regardless of visibility.
const everyField = groups.flatMap(step => step.flatMap(section => section.fields));
const boardField = ({ key }) => /^(property|inspection)/.test(key) && !/^property(Street|Unit|City|State|Zip)$/.test(key);

/** Starting answers: what is on the cards today. A saved draft replaces them. */
export function initialAnswers({ engagement, property, hoaContact }) {
  const answers = { ...engagement.owner.mailing, ...engagement.property };
  answers.contactName = engagement.owner.contact.name;
  answers.contactEmail = engagement.owner.contact.email;
  answers.contactPhone = engagement.owner.contact.phone;
  for (const field of everyField) {
    if (field.type === 'file' || !boardField(field)) continue;
    let value = property[field.key];
    if (!filled(value)) continue;
    if (field.key === 'inspectionAlarmOff') value = alarmOffBack[value] ?? '';
    if (field.key === 'propertyAssociationApprovalRequired' && value === 'Unsure') value = 'Unknown';
    if (field.key === 'propertyAssociationApprovalStatus') value = approvalStatusBack[value] ?? '';
    if (field.type === 'date') value = text(value).slice(0, 10);
    value = text(value);
    if (field.options && !field.options.includes(value)) continue;
    answers[field.key] = value;
  }
  if (hoaContact) {
    answers.hoaContactName = contactName(hoaContact);
    answers.hoaContactEmail = contactEmail(hoaContact);
    answers.hoaContactPhone = contactPhone(hoaContact);
  }
  return Object.fromEntries(Object.entries(answers).filter(([, value]) => value));
}

/** `{ key: [{ id, name, size }] }` from the file fields on a card. Signed download links are dropped on purpose. */
export function existingFiles(property) {
  const result = {};
  for (const key of Object.keys(fileFields)) {
    const list = [].concat(property[key] ?? []).filter(file => file && file.fileId);
    if (list.length) result[key] = list.map(({ fileId, name, size }) => ({ id: fileId, name: text(name), size: Number(size) || 0 }));
  }
  return result;
}

const sentence = (reason, proposed) => (proposed ? `${reason}: ${proposed}` : reason);

/**
 * Builds every write for a submission. Nothing here touches the network.
 * - `answers` are cleaned form answers, `files` the draft's uploads, `existing` the files already on the card.
 */
export function proposeSubmission({ engagement, answers, files, property, owner, ownerEditable, documents, hoaMatch = false, now }) {
  const visible = Object.fromEntries(steps.flatMap((_, step) => visibleGroups(step, engagement, answers)
    .flatMap(group => group.fields.map(field => [field.key, field]))));
  const followUps = [];
  const propertyFields = {};

  for (const [key, field] of Object.entries(visible)) {
    if (field.type === 'file' || !boardField(field)) continue;
    const answer = answers[key];
    if (!answer) {
      // An owner who emptied a text or number box on a corrections round expects the old value to go.
      if (filled(property[key]) && ['text', 'textarea', 'number', 'date'].includes(field.type)) propertyFields[key] = null;
      continue;
    }
    if (field.type === 'number') propertyFields[key] = Number(answer);
    else if (key === 'inspectionAlarmOff') propertyFields[key] = alarmOff[answer];
    else if (key === 'propertyAssociationApprovalRequired') propertyFields[key] = approvalRequired[answer] ?? answer;
    else if (key === 'propertyAssociationApprovalStatus') propertyFields[key] = approvalStatus[answer];
    else propertyFields[key] = answer;
  }
  if (answers.inspectionAlarmPresent === 'No' && visible.inspectionAlarmPresent) propertyFields.inspectionAlarmOff = 'Not applicable';

  const address = addressFrom(answers, 'property');
  if (address) propertyFields.propertyAddress = address;

  if (visible.proposedLegalName && answers.proposedLegalName && answers.proposedLegalName !== engagement.owner.legalName) {
    followUps.push({ reason: 'Legal name correction', proposed: answers.proposedLegalName });
  }
  if (visible.existingOwnerCorrection && answers.existingOwnerCorrection) {
    followUps.push({ reason: 'Owner details correction', proposed: answers.existingOwnerCorrection });
  }
  if (answers.propertyBefore1978 && engagement.signedBefore1978 && answers.propertyBefore1978 !== engagement.signedBefore1978) {
    // The agreement RedSail already has wins; staff decide whether the answer changes it.
    propertyFields.propertyBefore1978 = engagement.signedBefore1978;
    followUps.push({ reason: 'Year-built answer differs from the signed agreement', proposed: answers.propertyBefore1978 });
  }
  if (answers.propertyOccupancy === 'Tenant occupied') followUps.push({ reason: 'Coordinate inspection with tenant' });
  if (answers.propertyHasAssociation === 'Unsure') followUps.push({ reason: 'Confirm whether an association applies' });
  if (answers.propertyHasAssociation === 'Yes') {
    const required = answers.propertyAssociationApprovalRequired;
    if (required !== 'No' && (required !== 'Yes' || answers.propertyAssociationApprovalStatus !== 'Yes')) {
      followUps.push({ reason: 'Follow up on association approval' });
    }
  }
  if (answers.propertyPricingQuestions) followUps.push({ reason: 'Review pricing question', proposed: answers.propertyPricingQuestions });
  for (const { label } of documents) followUps.push({ reason: label + ' outstanding' });

  // Documents: several-file fields keep what staff already see and add the owner's uploads. A single-file field
  // is only filled when it is empty; otherwise the owner's file stays on the card as an attachment and staff are told.
  const onCard = existingFiles(property);
  for (const [key, { multiple, label }] of Object.entries(fileFields)) {
    if (!visible[key]) continue;
    const added = (files[key] ?? []).map(file => file.id);
    if (multiple) {
      if (added.length) propertyFields[key] = [...new Set([...(onCard[key] ?? []).map(file => file.id), ...added])];
    } else if (added.length) {
      if (onCard[key]?.length) followUps.push({ reason: `New file uploaded for ${label || key}; the file already on the card was kept` });
      else propertyFields[key] = added.at(-1);
    }
  }

  const owners = ownerEditable ? {
    ...(addressFrom(answers, 'mailing') ? { ownerMailingAddress: addressFrom(answers, 'mailing') } : {}),
    ownerIntakeSubmittedAt: now,
    ...(owner.stage === 'Corrections needed' ? { ownerIntakeResolvedAt: now } : {}),
    stage: stages.review,
  } : null;

  let hoa = visible.hoaContactName && [answers.hoaContactName, answers.hoaContactEmail, answers.hoaContactPhone].some(Boolean)
    ? { name: answers.hoaContactName || '', email: answers.hoaContactEmail || '', phone: answers.hoaContactPhone || '' }
    : null;
  // An address that already belongs to a contact is never edited or linked from a public form.
  if (hoa && hoaMatch) {
    followUps.push({ reason: 'Association contact needs review', proposed: [hoa.name, hoa.email, hoa.phone].filter(Boolean).join(', ') });
    hoa = null;
  }

  return {
    ownerChanges: owners,
    propertyChanges: { ...propertyFields, propertyIntakeSubmittedAt: now, stage: stages.review },
    hoa,
    followUps,
    followUpText: followUps.map(({ reason, proposed }) => '• ' + sentence(reason, proposed)).join('\n'),
  };
}

/**
 * What to write to the primary contact: only a changed name or phone number. A new number replaces the first
 * one and keeps the rest, and a company record is never renamed from a person's name field.
 */
export function contactChanges({ engagement, answers, contact }) {
  const changes = {};
  const current = engagement.owner.contact;
  if (!contact?.isCompany && answers.contactName && answers.contactName !== current.name) Object.assign(changes, splitName(answers.contactName));
  if (answers.contactPhone && answers.contactPhone !== current.phone) {
    const [first, ...rest] = [].concat(contact?.phone ?? []);
    changes.phone = [{ ...first, number: answers.contactPhone, type: first?.type ?? 'mobile' }, ...rest];
  }
  return Object.keys(changes).length ? changes : null;
}

export function hoaContactPayload({ name, email, phone }) {
  return {
    ...splitName(name),
    ...(email ? { email } : {}),
    ...(phone ? { phone: [{ number: phone, type: 'work' }] } : {}),
  };
}
