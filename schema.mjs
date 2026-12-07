export const steps = [
  { label: 'Owner details', title: 'Confirm owner details', description: 'Review the legal owner and primary contact RedSail has on file.' },
  { label: 'Property details', title: 'Tell us about the property', description: 'Confirm the address, home details, and current occupancy.' },
  { label: 'Inspection & access', title: 'Plan the inspection', description: 'Help our team coordinate access to the property.' },
  { label: 'Utilities & home', title: 'Utilities and home details', description: 'Share the information the RedSail team will need to manage the home.' },
  { label: 'HOA or condo', title: 'HOA or condo association', description: 'Let us know if an association has rules or approvals for renting this property.' },
  { label: 'Documents & review', title: 'Review and submit', description: 'Check your answers and see which documents still need attention.' },
];

const yesNo = ['Yes', 'No'];
const yesNoUnknown = [...yesNo, 'Unknown'];
const is = (key, value) => answers => answers[key] === value;
const isNot = (key, value) => answers => Boolean(answers[key]) && answers[key] !== value;
const field = (key, label, options = {}) => ({ key, label, type: 'text', ...options });
const select = (key, label, options, extra) => field(key, label, { type: 'select', options, ...extra });
const number = (key, label, min = 0) => field(key, label, { type: 'number', min, max: key === 'propertySquareFootage' ? 1000000 : 200 });
const note = (key, label, options) => field(key, label, { type: 'textarea', full: true, ...options });
// `multiple` fields map to Aptly "files" fields (several documents); the others to a single "file" field.
const file = (key, label, { when, multiple = false } = {}) => field(key, label, { type: 'file', full: true, multiple, when });
const address = (prefix, required) => [
  field(prefix + 'Street', 'Street address', { required, full: true }),
  field(prefix + 'Unit', 'Unit or suite', { full: true }),
  field(prefix + 'City', 'City', { required }),
  field(prefix + 'State', 'State', { required }),
  field(prefix + 'Zip', 'ZIP code', { required, inputmode: 'numeric' }),
];

const selfCoordination = answers => ['Vacant', 'Owner occupied'].includes(answers.propertyOccupancy);

export const groups = [
  [
    { title: 'Legal owner or entity', kind: 'entity', fields: [
      field('proposedLegalName', 'Proposed legal name', { full: true, when: is('requestLegalCorrection', 'Yes') }),
    ] },
    { title: 'Primary contact', kind: 'contact', fields: [
      field('contactName', 'Full name', { required: true }),
      field('contactEmail', 'Email address', { type: 'email', required: true, help: 'The email you signed in with. To change it, contact RedSail.' }),
      field('contactPhone', 'Phone number (optional)', { type: 'tel' }),
      note('existingOwnerCorrection', 'What should RedSail correct?', { when: is('requestOwnerCorrection', 'Yes') }),
    ] },
    { title: 'Legal entity mailing address', kind: 'mailing', fields: address('mailing', false) },
  ],
  [
    { title: 'Property address', fields: address('property', true) },
    { title: 'Home details', fields: [
      number('propertySquareFootage', 'Square footage', 1),
      number('propertyBedrooms', 'Bedrooms'),
      number('propertyFullBathrooms', 'Full bathrooms'),
      number('propertyHalfBathrooms', 'Half bathrooms'),
      select('propertyBefore1978', 'Built before 1978?', yesNoUnknown),
    ] },
    { title: 'Occupancy', fields: [
      select('propertyOccupancy', 'Current occupancy', ['Owner occupied', 'Vacant', 'Tenant occupied'], { required: true }),
      field('propertyMoveOutDate', 'Expected move-out date', { type: 'date', when: isNot('propertyOccupancy', 'Vacant') }),
    ] },
  ],
  [
    { title: 'Inspection coordination', kind: 'inspection', when: selfCoordination, fields: [
      select('inspectionOwnerAttending', 'Will you attend the inspection?', yesNo),
      note('inspectionAccessRequirements', 'Access instructions for the team', { when: is('inspectionOwnerAttending', 'No'), help: 'Share coordination details only. Keep entry and gate codes private.' }),
      select('inspectionAlarmPresent', 'Is there an alarm?', yesNoUnknown),
      select('inspectionAlarmOff', 'Can the alarm be switched off for the inspection?', yesNoUnknown, { when: is('inspectionAlarmPresent', 'Yes') }),
      select('inspectionGatedCommunity', 'Is the property in a gated community?', yesNoUnknown),
    ] },
  ],
  [
    { title: 'Utility providers', fields: ['Electricity', 'Gas', 'Water', 'Sewer', 'Trash'].map(name => field('property' + name + 'Provider', name + ' provider')) },
    { title: 'Lawn care', fields: [
      select('propertyLawnCare', 'Who handles lawn care?', ['Tenant', 'HOA or condo', 'Other', 'To confirm']),
      note('propertyLawnCareDetails', 'Lawn care details', { when: is('propertyLawnCare', 'Other') }),
    ] },
    { title: 'Appliances and warranties', fields: [
      note('propertyAppliances', 'Included appliances', { help: 'List appliances that will stay, including the washer and dryer if applicable.' }),
      note('propertyWarrantyDetails', 'Warranty details'),
      file('propertyWarrantyFiles', 'Warranty documents', { multiple: true }),
      field('propertyWaterShutoff', 'Main water shutoff location', { full: true }),
    ] },
    { title: 'Mailbox and parking', fields: [
      field('propertyMailbox', 'Mailbox location'),
      field('propertyParking', 'Parking instructions'),
    ] },
  ],
  [
    { title: 'Association status', fields: [
      select('propertyHasAssociation', 'Is there an HOA or condo association?', ['Yes', 'No', 'Unsure'], { required: true, full: true }),
    ] },
    { title: 'Association details', when: is('propertyHasAssociation', 'Yes'), fields: [
      field('propertyAssociationName', 'Association name', { full: true }),
      field('hoaContactName', 'Association contact name'),
      field('hoaContactEmail', 'Association contact email', { type: 'email' }),
      field('hoaContactPhone', 'Association contact phone', { type: 'tel' }),
      note('propertyAssociationRules', 'Rules and tenant or amenity requirements'),
      file('propertyAssociationDocuments', 'Association paperwork', { multiple: true }),
      select('propertyAssociationApprovalRequired', 'Is rental approval required?', yesNoUnknown),
      select('propertyAssociationApprovalStatus', 'Has rental approval been obtained?', ['Yes', 'No', 'Pending', 'Unknown'], {
        when: answers => answers.propertyAssociationApprovalRequired === 'Yes',
      }),
      file('propertyAssociationApprovalEvidence', 'Approval evidence', {
        when: answers => answers.propertyAssociationApprovalRequired === 'Yes' && answers.propertyAssociationApprovalStatus === 'Yes',
      }),
    ] },
  ],
  [
    { title: 'Pricing', fields: [note('propertyPricingQuestions', 'Pricing question (optional)')] },
  ],
];

export function visibleGroups(step, engagement, answers) {
  return groups[step].filter(group => !group.when || group.when(answers)).map(group => ({
    ...group,
    fields: group.fields.filter(field => {
      if (engagement.owner.relationship === 'existing') {
        if (group.kind === 'mailing') return false;
        if (group.kind === 'contact' && field.key !== 'existingOwnerCorrection') return false;
      }
      return !field.when || field.when(answers);
    }),
  }));
}

export function validateStep(step, engagement, answers) {
  const errors = {};
  for (const { fields } of visibleGroups(step, engagement, answers)) {
    for (const field of fields) {
      const value = answers[field.key];
      const required = field.required || ['proposedLegalName', 'existingOwnerCorrection'].includes(field.key);
      if (required && !value) errors[field.key] = 'Enter ' + field.label.toLowerCase() + '.';
      if (value && field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) errors[field.key] = 'Enter a valid email address.';
      if (value && field.type === 'number' && (!/^\d+$/.test(value) || Number(value) < field.min || Number(value) > field.max)) {
        errors[field.key] = 'Enter a whole number between ' + field.min + ' and ' + field.max + '.';
      }
      if (value && field.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) {
        errors[field.key] = 'Enter a valid date.';
      }
    }
  }
  if (step === 0 && answers.ownerConfirmed !== 'Yes') errors.ownerConfirmed = 'Confirm that you reviewed the owner details.';
  return errors;
}

const schemaFields = groups.flatMap(group => group.flatMap(section => section.fields));
export const fileFields = Object.fromEntries(schemaFields.filter(({ type }) => type === 'file').map(({ key, label, multiple, when }) => [key, { label, multiple, when }]));
export const maxFilesPerField = 5;
const flags = ['ownerConfirmed', 'requestLegalCorrection', 'requestOwnerCorrection'];

export function cleanAnswers(input) {
  const answers = {};
  for (const { key, type, options } of schemaFields) {
    if (type === 'file') continue;
    const value = typeof input?.[key] === 'string' ? input[key].trim().slice(0, 1000) : '';
    if (!options || options.includes(value)) answers[key] = value;
  }
  for (const flag of flags) if (input?.[flag] === 'Yes') answers[flag] = 'Yes';
  return answers;
}
