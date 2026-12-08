import { cleanAnswers, maxFilesPerField, steps, validateStep } from '../../schema.mjs';
import {
  AptlyError, contactsByEmail, fieldKey, getCard, listCards, ownerBoardId, propertyBoardId, saveCard, saveContact,
} from './aptly.js';
import {
  addDraftFile, claimSubmission, deleteDraft, draftFiles, failSubmission, finishSubmission,
  getDraft, getSubmission, recordHoaContact, reopenSubmission, saveDraft,
} from './db.js';
import { HttpError, unavailableError } from './http.js';
import {
  buildEngagement, contactChanges, hoaContactPayload, initialAnswers, existingFiles, pendingDocuments,
  personIds, proposeSubmission, stages,
} from './mapping.js';

const linkLabel = 'Owner Onboarding';
const linkFallback = 'i9iFLph4cz33BBdWN';
// A text field on the Property Onboarding board that staff read. It is looked up by label.
export const followUpLabel = 'Portal follow-ups';

const text = value => (typeof value === 'string' ? value : '');
const linkKey = env => fieldKey(env, propertyBoardId(env), linkLabel, linkFallback);

/** RedSail has confirmed the legal entity and the management agreement is fully signed. */
const ownerReady = owner => !owner.archived && owner.msaSignStatus === 'Fully signed' &&
  Boolean(owner.entityConfirmedAt) && Boolean(owner.ownerRelationship) && owner.ownerRelationship !== 'Needs review';

const ownerCanEdit = owner => owner.ownerRelationship === 'New entity' && stages.ownerOpen.includes(owner.stage);

async function linkedOwnerIds(env, property, key) {
  if (Array.isArray(property[key])) return property[key].map(link => link?._id).filter(Boolean);
  const full = await getCard(env, propertyBoardId(env), property._id);
  return [].concat(full[key] ?? []).map(link => link?._id).filter(Boolean);
}

/**
 * Every onboarding the signed-in contacts may open: properties awaiting information, sent back for corrections,
 * or submitted and waiting on RedSail. A property belongs to a contact only through an owner card whose
 * primary contact they are.
 */
export async function findCases(env, contactIds) {
  const owners = new Map();
  for (const contactId of contactIds) {
    const cards = await listCards(env, ownerBoardId(env), [{ fieldUuid: 'ownerPrimaryContact', operator: 'equal', value: { _id: contactId } }]);
    for (const card of cards) if (ownerReady(card) && personIds(card.ownerPrimaryContact).includes(contactId)) owners.set(card._id, card);
  }
  if (!owners.size) return [];
  const key = await linkKey(env);
  const properties = await listCards(env, propertyBoardId(env), [{ fieldUuid: 'stage', operator: 'anyIn', value: stages.propertyListed }], { pageSize: 200, maxPages: 10 });
  const cases = [];
  for (const property of properties) {
    if (property.archived) continue;
    const owner = (await linkedOwnerIds(env, property, key)).map(id => owners.get(id)).find(Boolean);
    if (owner) cases.push({ property, owner });
  }
  return cases;
}

const statusOf = property => (property.stage === stages.review ? 'submitted' : property.stage === 'Corrections needed' ? 'corrections' : 'open');
const addressLine = address => [address?.street, address?.unit, address?.city].filter(Boolean).join(', ');

export const caseSummary = ({ property, owner }) => ({
  id: property._id, address: addressLine(property.propertyAddress) || 'Property', ownerName: text(owner.ownerLegalName), status: statusOf(property),
});

/** Loads one case and proves the signed-in contact may act on it. Any failure looks the same to the caller. */
export async function loadCase(env, session, propertyId) {
  let property;
  try {
    property = await getCard(env, propertyBoardId(env), propertyId);
  } catch (error) {
    if (error instanceof AptlyError && [403, 404].includes(error.status)) throw unavailableError();
    throw error;
  }
  if (!property || property.archived || !stages.propertyListed.includes(property.stage)) throw unavailableError();
  const key = await linkKey(env);
  for (const ownerId of await linkedOwnerIds(env, property, key)) {
    let owner;
    try {
      owner = await getCard(env, ownerBoardId(env), ownerId);
    } catch (error) {
      if (error instanceof AptlyError && [403, 404].includes(error.status)) continue;
      throw error;
    }
    const contactId = personIds(owner?.ownerPrimaryContact).find(id => session.contactIds.includes(id));
    if (!owner || !contactId || !ownerReady(owner)) continue;
    const contacts = await contactsByEmail(env, session.email);
    const contact = contacts.find(candidate => candidate._id === contactId);
    if (!contact) continue;
    const ownerEditable = ownerCanEdit(owner);
    return { property, owner, contact, contactId, ownerEditable, engagement: buildEngagement({ owner, property, contact, ownerEditable }) };
  }
  throw unavailableError();
}

// A case sent back for corrections starts with every step open, so the owner can go straight to what changed.
const startingStep = property => (property.stage === 'Corrections needed' ? steps.length - 1 : 0);
const freshDraft = (answers, property) => ({ answers, step: 0, furthestStep: startingStep(property), revision: 0, savedAt: null });

/** Everything the portal needs to draw one case. Saved answers replace the card's values. */
export async function caseState(env, found) {
  const { property, owner, engagement, ownerEditable } = found;
  const saved = await getDraft(env, property._id);
  const hoa = [].concat(property.hoaContacts ?? [])[0];
  const base = initialAnswers({ engagement, property, hoaContact: hoa ? { fullName: hoa.name } : null });
  const draft = saved ?? freshDraft(base, property);
  draft.answers = { ...draft.answers, contactEmail: engagement.owner.contact.email };
  draft.files = await draftFiles(env, property._id);
  const submitted = property.stage === stages.review;
  const submission = submitted ? await getSubmission(env, property._id) : null;
  const corrections = property.stage === 'Corrections needed' ? {
    property: text(property.propertyReviewCorrections),
    owner: ownerEditable && owner.stage === 'Corrections needed' ? text(owner.ownerIntakeCorrections) : '',
  } : null;
  return {
    engagement, draft, existingFiles: existingFiles(property), documents: pendingDocuments(owner), corrections,
    // followUps is null when the record of what was asked is missing, so the owner is not told "nothing outstanding".
    receipt: submitted ? { receivedAt: property.propertyIntakeSubmittedAt || null, followUps: submission?.status === 'done' ? submission.followUps.map(({ reason }) => ({ reason })) : null } : null,
  };
}

const conflict = 'A newer draft is saved. Your current edits are still on screen. Open the latest draft in another tab to review both versions.';

/** Saves the draft, enforcing step order and the revision the browser last saw. */
export async function storeDraft(env, found, input) {
  const { property, engagement } = found;
  if (property.stage === stages.review) throw new HttpError(409, 'This onboarding has already been submitted.');
  const saved = await getDraft(env, property._id);
  const revision = saved?.revision ?? 0;
  if (input.revision !== revision) throw new HttpError(409, conflict);
  const answers = { ...cleanAnswers(input.answers), contactEmail: engagement.owner.contact.email };
  const step = input.step;
  if (!Number.isInteger(step) || step < 0 || step >= steps.length) throw new HttpError(400, 'Select a valid onboarding step.');
  const furthest = saved?.furthestStep ?? startingStep(property);
  if (step > furthest && (!input.advance || step !== furthest + 1)) throw new HttpError(400, 'Continue through the onboarding steps in order.');
  if (input.advance && step - 1 >= 0) {
    const errors = validateStep(step - 1, engagement, answers);
    if (Object.keys(errors).length) throw new HttpError(422, 'Review the highlighted fields.', { step: step - 1, errors });
  }
  const stored = await saveDraft(env, property._id, revision, { step, furthestStep: Math.max(furthest, step), answers });
  if (!stored) throw new HttpError(409, conflict);
}

/** Remembers an upload (already attached to the property card) as part of the owner's draft. */
export async function recordUpload(env, propertyId, field, file, { multiple }) {
  const added = await addDraftFile(env, propertyId, field, file, { multiple, limit: maxFilesPerField });
  if (!added) throw new HttpError(409, `You can attach up to ${maxFilesPerField} files here.`);
}

/**
 * Writes the submission to Aptly. Each write is repeatable (cards and contacts are updated by id, the
 * association contact id is remembered), so a retry after a failure finishes the job instead of duplicating it.
 * The stage change on the property card is last: until it lands the owner can still retry.
 */
export async function submitCase(env, found, input) {
  const { property, owner, contact: contactRecord, contactId, engagement, ownerEditable } = found;
  if (property.stage === stages.review) return;
  const saved = await getDraft(env, property._id);
  if (input.revision !== (saved?.revision ?? 0)) throw new HttpError(409, conflict);
  const answers = { ...cleanAnswers(input.answers), contactEmail: engagement.owner.contact.email };
  for (const number of steps.keys()) {
    const errors = validateStep(number, engagement, answers);
    if (Object.keys(errors).length) throw new HttpError(422, 'Review the highlighted fields.', { step: number, errors });
  }
  const files = await draftFiles(env, property._id);
  const documents = pendingDocuments(owner);
  const prior = await getSubmission(env, property._id);

  // An address that already belongs to a contact is not edited or linked from the form (see proposeSubmission).
  // Once a contact has been created for this property on an earlier attempt, that one is ours to update.
  let hoaMatch = false;
  if (answers.hoaContactEmail && !prior?.hoaContactId) hoaMatch = (await contactsByEmail(env, answers.hoaContactEmail)).length > 0;

  const plan = proposeSubmission({ engagement, answers, files, property, owner, ownerEditable, documents, hoaMatch, now: new Date().toISOString() });
  const followUpKey = await fieldKey(env, propertyBoardId(env), followUpLabel, null);
  if (plan.followUps.length && !followUpKey) {
    console.error('portal error', 'MissingField', '', followUpLabel);
    throw new HttpError(503, 'The owner portal is not fully set up yet. Contact RedSail.');
  }

  // Another request may have finished this submission since the page was loaded; never write over it.
  const alreadyReview = async () => (await getCard(env, propertyBoardId(env), property._id)).stage === stages.review;
  if (prior?.status === 'done') {
    if (await alreadyReview()) return;
    await reopenSubmission(env, property._id);
  }
  if (!(await claimSubmission(env, property._id))) {
    throw new HttpError(409, 'Your submission is already being processed. Wait a moment, then refresh this page.');
  }
  try {
    const fresh = await getCard(env, propertyBoardId(env), property._id);
    if (fresh.stage === stages.review) {
      // Lost a race with a finished submission: put its record back and leave the cards alone.
      await finishSubmission(env, property._id, fresh.propertyIntakeSubmittedAt ?? null, prior?.followUps ?? []).catch(() => {});
      return;
    }
    const contact = ownerEditable ? contactChanges({ engagement, answers, contact: contactRecord }) : null;
    if (contact) await saveContact(env, { _id: contactId, ...contact });

    let hoaIds = [].concat(property.hoaContacts ?? []).map(person => person?._id).filter(Boolean);
    if (plan.hoa) {
      const known = (await getSubmission(env, property._id))?.hoaContactId;
      const sameAsFirst = [].concat(property.hoaContacts ?? [])[0]?.name === plan.hoa.name && !plan.hoa.email && !plan.hoa.phone;
      let hoaId = known || (sameAsFirst ? hoaIds[0] : null);
      if (known) {
        await saveContact(env, { _id: known, ...hoaContactPayload(plan.hoa) });
      } else if (!hoaId) {
        const created = await saveContact(env, hoaContactPayload(plan.hoa));
        hoaId = created?._id;
        if (!hoaId) throw new AptlyError(502, 'save contact');
        await recordHoaContact(env, property._id, hoaId);
      }
      hoaIds = [hoaId, ...hoaIds.filter(id => id !== hoaId)];
    }

    if (plan.ownerChanges) await saveCard(env, ownerBoardId(env), { _id: owner._id, ...plan.ownerChanges });
    await saveCard(env, propertyBoardId(env), {
      _id: property._id,
      ...plan.propertyChanges,
      ...(plan.hoa ? { hoaContacts: hoaIds.map(_id => ({ _id })) } : {}),
      ...(followUpKey ? { [followUpKey]: plan.followUpText || null } : {}),
    });
  } catch (error) {
    await failSubmission(env, property._id).catch(() => {});
    if (error instanceof HttpError) throw error;
    console.error('portal error', 'SubmitFailed', error?.status ?? '', error?.label ?? '');
    throw new HttpError(502, 'Your answers could not be saved. Nothing was lost. Please try again.');
  }
  // The cards are saved. Bookkeeping that fails now must not make the owner resubmit.
  try {
    await finishSubmission(env, property._id, plan.propertyChanges.propertyIntakeSubmittedAt, plan.followUps);
    await deleteDraft(env, property._id);
  } catch {
    console.error('portal error', 'FinishFailed', '', '');
  }
}
