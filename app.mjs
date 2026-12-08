import { steps, validateStep, visibleGroups } from './schema.mjs';

const main = document.querySelector('main');
const icons = {
  arrow: '<path d="M4 8h11m-4-4 4 4-4 4"/>',
  back: '<path d="M14 8H3m4-4L3 8l4 4"/>',
  lock: '<rect x="3.7" y="7" width="8.6" height="7" rx="1.4"/><path d="M5.6 7V4.6a2.4 2.4 0 1 1 4.8 0V7m-2.4 3v1.3"/>',
  home: '<path d="m2 7 6-5 6 5M4 6v7h8V6M7 13V9h2v4"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.2v3.5m0-5.3h.01"/>',
  check: '<path d="m3.5 8.5 3 3 6-6.5"/>',
};
const icon = (name, size = 16) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
const escape = (value = '') => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const route = path => window.history.replaceState(null, '', path);
const sessionExpired = 'Your session expired. Verify your access again to resume.';
let state;
let ownerIntake;
let cases = [];
let caseId;
let answers = {};
let step = 0;
let maxVisited = 0;
let mode = 'auth';
let stage = 0;
let registering = window.location.pathname === '/register';
let challenge;
let resendAt = 0;
let resendTimer;
let email = '';
let accessNote = '';
let errors = {};
let busy = false;
let dirty = false;
let expiryTimer;
let recovery;
let sessionExpiresAt;
let turnstileSiteKey = null;
let turnstileToken = '';
let turnstileWidget;
const fileMessages = {};

async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.message), {
    status: response.status, details: data.details, retryAfter: Number(response.headers.get('Retry-After')) || 0,
  });
  if (data.expiresAt) watchSession(data.expiresAt);
  return data;
}

function watchSession(expiresAt) {
  sessionExpiresAt = expiresAt;
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => exitScreen(sessionExpired), Math.max(0, expiresAt - Date.now()));
}

function focusTitle() {
  document.querySelector('h1')?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function status(message, level = 'error', focus = false) {
  const target = document.querySelector('.form-status');
  if (!target) return;
  target.textContent = message;
  target.className = 'form-status notice ' + level;
  if (focus) target.focus();
}

function applyState(next) {
  state = next;
  answers = { ...next.draft.answers };
  step = next.draft.step;
  maxVisited = next.draft.furthestStep ?? step;
  dirty = false;
  errors = {};
  mode = 'wizard';
}

function exitScreen(note, keepEdits = true) {
  if (keepEdits && state && dirty) {
    recovery = { id: state.engagement.id, revision: state.draft.revision, answers: { ...answers }, step };
  } else {
    recovery = undefined;
  }
  clearTimeout(expiryTimer);
  state = undefined;
  ownerIntake = undefined;
  cases = [];
  caseId = undefined;
  answers = {};
  errors = {};
  maxVisited = 0;
  dirty = false;
  accessNote = note;
  stage = 0;
  registering = false;
  challenge = undefined;
  email = '';
  mode = 'auth';
  route('/');
  renderAuth(true);
}

function accessDescription() {
  if (stage === 1) return 'Enter the six-digit code from your email. It expires in ten minutes.';
  return registering
    ? 'Enter your name and the email address you want to use with RedSail.'
    : 'Enter the email address RedSail has for you. We will email you a verification code.';
}

function renderAuth(focus = false) {
  if (turnstileWidget !== undefined) window.turnstile?.remove?.(turnstileWidget);
  turnstileWidget = undefined;
  main.innerHTML = `
    <div class="auth-layout">
      <section class="welcome-photo" aria-label="About owner onboarding">
        <div class="welcome-copy">
          <h2>A smoother start<br>for your property.</h2>
          <p>Confirm the details RedSail needs to begin managing your home.</p>
        </div>
      </section>
      <section class="auth-content" aria-labelledby="page-title">
        <div class="icon-tile">${icon('lock', 23)}</div>
        <h1 id="page-title" tabindex="-1">${stage === 1 ? 'Check your email' : registering ? 'Register as an owner' : 'Owner onboarding'}</h1>
        <p class="lead">${accessDescription()}</p>
        ${accessNote ? `<p class="notice info" role="status">${escape(accessNote)}</p>` : ''}
        <form class="access-form" id="access-form" novalidate>
          <p class="form-status" role="alert" tabindex="-1"></p>
          ${stage === 0 ? `
            ${registering ? `<div class="fields">
              <div class="field"><label for="first-name">First name</label>
                <input class="control" id="first-name" name="firstname" autocomplete="given-name" maxlength="100" required></div>
              <div class="field"><label for="last-name">Last name</label>
                <input class="control" id="last-name" name="lastname" autocomplete="family-name" maxlength="100" required></div>
            </div>` : ''}
            <div class="field">
              <label for="access-email">Email address</label>
              <input class="control" id="access-email" name="email" type="email" autocomplete="email" maxlength="254" required value="${escape(email)}">
            </div>
            ${turnstileSiteKey ? '<div id="turnstile-container" class="turnstile"></div>' : ''}
            <div class="form-buttons">
              <button class="button primary wide" type="submit">${registering ? 'Register and email my code' : 'Email my code'} ${icon('arrow')}</button>
              <button class="text-button" type="button" data-action="${registering ? 'auth-back' : 'register'}">
                ${registering ? 'Back to sign-in' : 'Register as an owner'}
              </button>
            </div>` :
          `<div class="field"><label for="access-code">Verification code</label>
            <input class="control" id="access-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>
            <div class="hint">If the request went through, a code is on its way to ${escape(email)}. Check your spam folder if you do not see it.</div>
          </div>
          <div class="form-buttons">
            <button class="button primary" type="submit">Verify and continue ${icon('arrow')}</button>
            <button class="button secondary" type="button" data-action="resend-code" aria-describedby="resend-wait" disabled>Resend code</button>
            <button class="text-button" type="button" data-action="auth-back">Use a different email</button>
            <button class="text-button" type="button" data-action="register">Register as an owner</button>
          </div>
          <p id="resend-wait" class="muted" hidden></p>`}
        </form>
      </section>
    </div>`;
  if (stage === 0) mountTurnstile();
  refreshResendControl();
  if (focus) focusTitle();
}

function refreshResendControl() {
  clearTimeout(resendTimer);
  const button = main.querySelector('[data-action="resend-code"]');
  const wait = document.getElementById('resend-wait');
  if (!button || !wait) return;
  const seconds = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
  button.disabled = busy || seconds > 0;
  wait.hidden = seconds === 0;
  wait.textContent = seconds ? `You can request another code in ${seconds}s.` : '';
  if (seconds) resendTimer = setTimeout(refreshResendControl, 1000);
}

function showCodeEntry(nextChallenge, note = '') {
  challenge = nextChallenge;
  resendAt = Date.now() + 60_000;
  stage = 1;
  registering = false;
  accessNote = note;
  route('/');
  renderAuth(true);
  document.getElementById('access-code')?.focus();
}

function mountTurnstile() {
  turnstileToken = '';
  turnstileWidget = undefined;
  const target = document.getElementById('turnstile-container');
  if (!target) return;
  const render = () => {
    if (!target.isConnected || typeof window.turnstile?.render !== 'function') return;
    turnstileWidget = window.turnstile.render(target, {
      sitekey: turnstileSiteKey,
      callback: token => { turnstileToken = token; },
      'expired-callback': () => { turnstileToken = ''; },
    });
  };
  if (typeof window.turnstile?.render === 'function') {
    render();
  } else if (!document.getElementById('turnstile-script')) {
    const script = document.createElement('script');
    script.id = 'turnstile-script';
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = render;
    document.head.append(script);
  } else {
    document.getElementById('turnstile-script').addEventListener('load', render, { once: true });
  }
}

const statusLabels = { open: 'Ready to start', corrections: 'Changes requested', submitted: 'Submitted' };

function renderChooser(focus = false) {
  mode = 'chooser';
  main.innerHTML = `<article class="message-page">
    <div class="icon-tile">${icon('home', 24)}</div>
    <h1 tabindex="-1">Choose a property</h1>
    <p class="lead">RedSail has more than one property waiting on you. Pick one to start or resume.</p>
    <ul class="case-list">${cases.map(item => `<li><button type="button" class="case-item" data-action="open-case" data-case="${escape(item.id)}">
      <span><strong>${escape(item.address)}</strong><small>${escape(item.ownerName)} · ${statusLabels[item.status]}</small></span>
      <span class="case-arrow">${icon('arrow')}</span></button></li>`).join('')}</ul>
    <p class="form-status" role="alert" tabindex="-1"></p>
    <div class="form-buttons"><button type="button" class="text-button" data-action="exit">Sign out</button></div>
  </article>`;
  if (focus) focusTitle();
}

async function openCase(id) {
  caseId = id;
  applyState(await api('case/' + encodeURIComponent(id)));
  route('/onboarding');
  renderWizard(true);
}

async function showCases(next, focus = true) {
  cases = next;
  if (cases.length === 1) {
    await openCase(cases[0].id);
  } else if (cases.length) {
    route('/onboarding');
    renderChooser(focus);
  } else {
    const result = await api('owner-intake');
    renderOwnerIntake(result.intake, focus);
  }
}

function renderOwnerIntake(intake, focus = true) {
  ownerIntake = intake;
  mode = 'owner-intake';
  route('/onboarding');
  let title;
  let lead;
  let content = '';
  if (intake.status === 'open') {
    title = 'Owner information';
    lead = 'Confirm your legal owner or entity details so RedSail can review your onboarding.';
    const { answers: draft } = intake.draft;
    const field = (key, label, max, full = false) => `
      <div class="field ${full ? 'full' : ''}">
        <label for="owner-${key}">${label}</label>
        <input class="control" id="owner-${key}" name="${key}" maxlength="${max}" value="${escape(draft[key])}"
          ${key === 'legalName' ? (intake.confirmedName ? 'readonly' : 'required') : ''}>
        <small class="field-error" id="owner-error-${key}" hidden></small>
      </div>`;
    content = `${intake.corrections ? `<p class="notice info">${escape(intake.corrections)}</p>` : ''}
      <p class="muted">Verified email · ${escape(intake.email)}</p>
      <form id="owner-intake-form" class="flow-form" novalidate>
        ${field('legalName', 'Legal owner or entity name', 200, true)}
        <section class="section-card">
          <h2>Mailing address (optional)</h2>
          <div class="fields">
            ${field('mailingStreet', 'Street address', 200, true)}
            ${field('mailingUnit', 'Unit or suite', 80, true)}
            ${field('mailingCity', 'City', 100)}
            ${field('mailingState', 'State', 100)}
            ${field('mailingZip', 'Postal code', 30)}
          </div>
        </section>
        ${intake.draft.savedAt ? '<p class="muted" role="status">Draft saved.</p>' : ''}
        <div class="form-buttons">
          <button type="submit" class="button primary" data-owner-action="submit">Submit owner information ${icon('arrow')}</button>
          <button type="submit" class="button secondary" data-owner-action="draft">Save draft</button>
        </div>
      </form>`;
  } else if (intake.status === 'submitted') {
    title = intake.stage === 'Ready for review' ? 'Owner information received' : 'Owner onboarding';
    lead = intake.stage === 'Ready for review'
      ? 'Your owner information is ready for RedSail to review.'
      : 'RedSail is handling your owner onboarding. Contact RedSail if you have a question.';
  } else {
    title = 'No linked onboarding yet';
    lead = 'Your email is verified. If you already started onboarding with another email, ask RedSail to link your owner contact.';
    if (intake.status === 'available') {
      content = '<div class="form-buttons"><button class="button primary" type="button" data-action="start-owner-intake">Start owner onboarding</button></div>';
    }
  }
  main.innerHTML = `<article class="message-page">
    <h1 tabindex="-1">${title}</h1>
    <p class="lead">${lead}</p>
    <p class="form-status" role="alert" tabindex="-1"></p>
    ${content}
    <div class="form-buttons">
      <a class="button secondary" href="/help">Contact RedSail</a>
      <button class="text-button" type="button" data-action="exit">Sign out</button>
    </div>
  </article>`;
  if (focus) focusTitle();
}

const fileTypes = '.pdf,.jpg,.jpeg,.png,.heic,.docx';
const size = bytes => (bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB');

function fileControl({ key, label, multiple }) {
  const added = state.draft.files?.[key] ?? [];
  const onFile = state.existingFiles?.[key] ?? [];
  const hideChooser = !multiple && added.length > 0;
  return `<div class="field full file-field">
    <span id="${key}">${label}</span>
    <span class="hint">PDF, JPG, PNG, HEIC or DOCX, up to 10 MB each.${multiple ? ' You can attach up to 5.' : ''}</span>
    ${onFile.length ? `<ul class="file-list" aria-label="Already with RedSail">${onFile.map(file => `<li><span>${escape(file.name)}</span><span class="muted">Already with RedSail</span></li>`).join('')}</ul>` : ''}
    ${added.length ? `<ul class="file-list" aria-label="Attached now">${added.map(file => `<li><span>${escape(file.name)} <span class="muted">${size(file.size)}</span></span>
      <button class="text-button" type="button" data-action="remove-file" data-key="${key}" data-file="${escape(file.id)}" aria-label="Remove ${escape(file.name)}">Remove</button></li>`).join('')}</ul>` : ''}
    ${hideChooser ? '' : `<div class="file-actions"><input class="visually-hidden" type="file" id="file-${key}" data-upload="${key}" accept="${fileTypes}" aria-describedby="status-${key}">
      <label class="button secondary" for="file-${key}">${added.length ? 'Add another file' : 'Choose a file'}</label></div>`}
    <small class="field-error" role="status" id="status-${key}">${escape(fileMessages[key] || '')}</small>
  </div>`;
}

function control(field) {
  const { key, label, type, full, help } = field;
  const value = answers[key] ?? '';
  const error = errors[key];
  if (type === 'file') return fileControl(field);
  const described = [help ? 'hint-' + key : '', error ? 'error-' + key : ''].filter(Boolean).join(' ');
  const attr = `class="control" id="${key}" name="${key}" maxlength="1000" ${described ? `aria-describedby="${described}"` : ''} ${error ? 'aria-invalid="true"' : ''} ${field.required || ['proposedLegalName', 'existingOwnerCorrection'].includes(key) ? 'required' : ''} ${key === 'contactEmail' ? 'readonly' : ''}`;
  let widget;
  if (type === 'select') {
    widget = `<select ${attr}><option value="">Select an option</option>${field.options.map(option => `<option ${value === option ? 'selected' : ''}>${escape(option)}</option>`).join('')}</select>`;
  } else if (type === 'textarea') {
    widget = `<textarea ${attr} rows="3">${escape(value)}</textarea>`;
  } else {
    const number = type === 'number' ? `min="${field.min}" max="${field.max}" step="1"` : '';
    widget = `<input ${attr} type="${type}" ${number} ${field.inputmode ? `inputmode="${field.inputmode}"` : ''} value="${escape(value)}">`;
  }
  return `<div class="field ${full ? 'full' : ''}">
    <label for="${key}">${label}</label>${widget}
    ${help || error ? `<div class="field-messages">
      ${help ? `<small class="hint" id="hint-${key}">${help}</small>` : ''}
      ${error ? `<small class="field-error" id="error-${key}">${escape(error)}</small>` : ''}
    </div>` : ''}
  </div>`;
}

function toggleCorrection(key, label, id) {
  const active = answers[key] === 'Yes';
  return `<button class="text-button" type="button" data-action="correction" data-key="${key}" aria-expanded="${active}" ${active ? `aria-controls="${id}"` : ''}>
    ${active ? 'Cancel correction' : label}</button>`;
}

function sectionCard(group) {
  const { owner } = state.engagement;
  let summary = '';
  if (group.kind === 'entity') summary = `<p class="signed-value">${escape(owner.legalName)}</p>
    <p class="muted">Legal name on the signed management agreement</p>
    ${toggleCorrection('requestLegalCorrection', 'Suggest a legal name correction', 'proposedLegalName')}`;
  if (group.kind === 'contact' && owner.relationship === 'existing') {
    summary = `<p class="signed-value">${escape(owner.contact.name)}</p>
      <p class="muted">${escape(owner.contact.email)}${owner.contact.phone ? ' · ' + escape(owner.contact.phone) : ''}</p>
      ${toggleCorrection('requestOwnerCorrection', 'Flag a contact or mailing address correction', 'existingOwnerCorrection')}`;
  }
  if (group.kind === 'mailing' && owner.relationship === 'existing') {
    const { mailingStreet, mailingUnit, mailingCity, mailingState, mailingZip } = owner.mailing;
    summary = `<p>${escape([mailingStreet, mailingUnit, mailingCity, mailingState, mailingZip].filter(Boolean).join(', '))}</p>`;
  }
  if (group.kind === 'inspection') summary = '<p class="muted">RedSail will use these details to coordinate the inspection.</p>';
  return `<section class="section-card"><h2>${group.title}</h2>${summary}
    ${group.fields.length ? `<div class="fields">${group.fields.map(control).join('')}</div>` : ''}
  </section>`;
}

function reviewSections() {
  const cards = steps.slice(0, 5).map(({ label }, index) => {
    const fields = visibleGroups(index, state.engagement, answers).flatMap(group => group.fields);
    const rows = index === 0 ? [['Signed legal name', state.engagement.owner.legalName], ['Owner details reviewed', answers.ownerConfirmed]] : [];
    if (index === 0 && state.engagement.owner.relationship === 'existing') {
      rows.push(['Primary contact on file', state.engagement.owner.contact.name]);
    }
    rows.push(...fields.filter(({ key, type }) => (type === 'file' ? state.draft.files?.[key]?.length : answers[key]))
      .map(({ key, label, type }) => [label, type === 'file' ? state.draft.files[key].map(file => file.name).join(', ') : answers[key]]));
    if (index === 2 && answers.propertyOccupancy === 'Tenant occupied') rows.push(['Inspection', 'RedSail will coordinate with the tenant']);
    return `<section class="review-section"><header><h3>${label}</h3>
      <button class="text-button" type="button" data-action="go" data-step="${index}" aria-label="Edit ${escape(label)}">Edit</button></header>
      ${rows.length ? `<dl>${rows.map(([name, value]) => `<dt>${escape(name)}</dt><dd>${escape(value || 'To confirm')}</dd>`).join('')}</dl>` : '<p class="muted">No details entered.</p>'}</section>`;
  }).join('');
  const documents = state.documents.length
    ? `<ul class="document-list">${state.documents.map(({ label }) => `<li><strong>${label}</strong> · Outstanding</li>`).join('')}</ul>
      <p class="muted">RedSail will follow up on outstanding forms.</p>`
    : '<p class="muted">No owner documents are currently due.</p>';
  return `<section class="section-card"><h2>Owner documents</h2>${documents}</section>
    ${sectionCard(visibleGroups(step, state.engagement, answers)[0])}
    <section class="section-card"><h2>Your answers</h2><div class="review-list">${cards}</div></section>`;
}

function stepBody() {
  if (step === 5) return reviewSections();
  let content = visibleGroups(step, state.engagement, answers).map(sectionCard).join('');
  if (step === 0) {
    content += `<div><label class="check ${errors.ownerConfirmed ? 'error' : ''}"><input type="checkbox" id="ownerConfirmed"
      name="ownerConfirmed" ${answers.ownerConfirmed === 'Yes' ? 'checked' : ''} ${errors.ownerConfirmed ? 'aria-invalid="true" aria-describedby="error-ownerConfirmed"' : ''} required>
      <span>I reviewed the owner and contact details.</span></label>
      ${errors.ownerConfirmed ? `<p class="field-error" id="error-ownerConfirmed">${escape(errors.ownerConfirmed)}</p>` : ''}
    </div>`;
  }
  if (step === 2 && answers.propertyOccupancy === 'Tenant occupied') {
    content += '<p class="notice info">RedSail will coordinate the inspection directly with the tenant.</p>';
  }
  if (step === 4 && answers.propertyHasAssociation === 'Unsure') {
    content += '<p class="notice info">The RedSail team will help confirm whether an association applies.</p>';
  }
  if (step === 4 && answers.propertyHasAssociation === 'Yes' && answers.propertyAssociationApprovalRequired === 'Yes' && answers.propertyAssociationApprovalStatus !== 'Yes') {
    content += '<p class="notice info">The RedSail team will follow up on the outstanding approval.</p>';
  }
  return content;
}

function wizardNav() {
  return `<nav class="step-nav" aria-label="Onboarding progress"><h2>Onboarding steps</h2>
    <ol>${steps.map(({ label }, index) => {
      const item = `<span class="step-index">${index < step ? icon('check', 14) : index + 1}</span><span>${label}</span>`;
      if (index === step) return `<li><span class="step-item" aria-current="step">${item}</span></li>`;
      if (index <= maxVisited) return `<li><button type="button" data-action="go" data-step="${index}" class="step-item ${index < step ? 'done' : ''}">${item}</button></li>`;
      return `<li><span class="step-item">${item}</span></li>`;
    }).join('')}</ol></nav>`;
}

function receiptPage() {
  const { receipt } = state;
  const property = state.engagement.property;
  main.innerHTML = `<article class="message-page">
    <div class="icon-tile">${icon('check', 24)}</div>
    <h1 tabindex="-1">Submission received</h1>
    <p class="lead">RedSail has your onboarding answers for ${escape(property.propertyStreet)}. Our team will review them and be in touch if anything else is needed.</p>
    ${receipt.followUps === null ? '<p class="notice success">RedSail will contact you if anything else is needed.</p>' : receipt.followUps.length ? `<section class="section-card"><h2>RedSail follow-up</h2><ul class="follow-up-list">
      ${receipt.followUps.map(({ reason }) => `<li>${escape(reason)}</li>`).join('')}
    </ul></section>` : '<p class="notice success">There are no outstanding items.</p>'}
    <div class="form-buttons">
      ${cases.length > 1 ? `<button type="button" class="button secondary" data-action="switch">${icon('back')} Your properties</button>` : ''}
      <button type="button" class="button primary" data-action="exit">Sign out ${icon('arrow')}</button>
    </div>
    <p class="form-status" role="alert" tabindex="-1"></p>
  </article>`;
}

function correctionsNotice() {
  const { corrections } = state;
  if (!corrections) return '';
  const notes = [corrections.owner && ['Owner details', corrections.owner], corrections.property && ['Property details', corrections.property]].filter(Boolean);
  return `<section class="notice info corrections" role="status"><strong>RedSail asked for changes.</strong>
    ${notes.length ? notes.map(([title, note]) => `<p><span class="muted">${title}</span><br>${escape(note)}</p>`).join('') : '<p>Review your answers, update anything that needs it, then submit again.</p>'}</section>`;
}

function recoveryView() {
  const rows = steps.flatMap((_, index) => visibleGroups(index, state.engagement, recovery.answers)
    .flatMap(group => group.fields)
    .filter(({ key, type }) => type !== 'file' && (recovery.answers[key] || '') !== (state.draft.answers[key] || '')));
  return `<details class="section-card review-section"><summary>Unsaved changes from your previous session</summary>
    <dl>${rows.map(({ key, label }) => `<dt>${escape(label)}</dt><dd>${escape(recovery.answers[key] || 'Cleared')}</dd>`).join('')}</dl>
    <button class="text-button" type="button" data-action="discard-recovery">Dismiss previous edits</button></details>`;
}

function renderWizard(focus = false) {
  if (state.receipt) {
    receiptPage();
  } else {
    const property = state.engagement.property;
    const meta = steps[step];
    main.innerHTML = `<div class="workspace">
      <div class="workspace-bar"><p>Owner onboarding</p><div>
        ${cases.length > 1 ? '<button class="button secondary" type="button" data-action="switch">Your properties</button>' : ''}
        <button class="button secondary" type="button" data-action="save-exit">Save and exit</button>
      </div></div>
      <div class="wizard-grid">
        <aside class="sidebar">
          <section class="property-summary">
            <div class="icon-tile">${icon('home', 18)}</div>
            <h2>${escape(property.propertyStreet)}</h2>
            <p>${escape(property.propertyCity)}, ${escape(property.propertyState)} ${escape(property.propertyZip)}</p>
          </section>
          ${wizardNav()}
        </aside>
        <article class="wizard-content" aria-labelledby="page-title">
          <div class="progress-info"><span>Step ${step + 1} of ${steps.length}</span><span>${state.draft.savedAt ? 'Draft saved' : 'New draft'}</span></div>
          <progress value="${step + 1}" max="${steps.length}" aria-label="Onboarding progress"></progress>
          <div class="wizard-title"><h1 id="page-title" tabindex="-1">${meta.title}</h1><p>${meta.description}</p></div>
          <form id="flow-form" class="flow-form" novalidate>
            <p class="form-status" role="alert" tabindex="-1"></p>
            ${correctionsNotice()}
            ${recovery?.id === state.engagement.id ? recoveryView() : ''}
            ${stepBody()}
            <div class="wizard-actions">
              <div>${step > 0 ? `<button class="button secondary" type="button" data-action="go" data-step="${step - 1}">${icon('back')} Back</button>` : ''}</div>
              <div class="form-buttons">
                ${step < 5 && maxVisited === 5 ? '<button class="text-button" type="button" data-action="go" data-step="5">Return to review</button>' : ''}
                <button class="button primary" type="submit">${step === 5 ? 'Submit onboarding' : 'Continue'} ${icon('arrow')}</button>
              </div>
            </div>
          </form>
        </article>
      </div>
    </div>`;
  }
  if (focus) focusTitle();
}

function renderInfo(path) {
  let content;
  if (path === '/help') {
    content = '<h1 tabindex="-1">Contact &amp; help</h1><p class="lead">For help signing in, with an onboarding question, or to correct something you have already submitted, contact RedSail at <a href="mailto:info@redsailpm.com">info@redsailpm.com</a> or through your existing onboarding conversation.</p><p>Sign in with the email address RedSail has on file for you. If your code does not arrive, check your spam folder or ask RedSail to confirm that address.</p>';
  } else if (path === '/accessibility') {
    content = '<h1 tabindex="-1">Accessibility</h1><p class="lead">Use the Accessibility tools button in the lower-left corner to adjust text size, contrast, font, and link underlining.</p><p>If you need help completing onboarding, contact RedSail at <a href="mailto:info@redsailpm.com">info@redsailpm.com</a> or through your existing onboarding conversation.</p>';
  } else {
    content = '<h1 tabindex="-1">Page unavailable</h1><p class="lead">Return to the owner portal to open or resume your onboarding.</p>';
  }
  main.innerHTML = `<article class="message-page">${content}<div class="form-buttons"><a class="button primary" href="/">Return to owner portal ${icon('arrow')}</a></div></article>`;
}

function setBusy(active) {
  busy = active;
  main.querySelectorAll('button, input, select, textarea').forEach(control => { control.disabled = active; });
  refreshResendControl();
}

function showErrors(nextErrors, relatedStep = step) {
  step = relatedStep;
  errors = nextErrors;
  renderWizard();
  status('Review the highlighted fields.');
  document.getElementById(Object.keys(errors)[0])?.focus();
}

async function run(action) {
  if (busy) return;
  setBusy(true);
  try {
    await action();
  } catch (error) {
    if (error.status === 401 && mode !== 'auth') {
      exitScreen(sessionExpired);
    } else if (mode === 'wizard' && error.details?.errors) {
      showErrors(error.details.errors, error.details.step);
    } else {
      status(error.message || 'Something went wrong. Please try again.', 'error', true);
    }
  } finally {
    setBusy(false);
  }
}

async function save(nextStep, options = {}) {
  const next = await api(`case/${encodeURIComponent(caseId)}/${options.submit ? 'submit' : 'draft'}`, {
    revision: state.draft.revision,
    step: nextStep,
    advance: options.advance,
    answers,
  });
  applyState(next);
}

async function upload(key, file) {
  fileMessages[key] = '';
  if (file.size > 10 * 1024 * 1024) {
    fileMessages[key] = 'Files can be up to 10 MB.';
    renderWizard();
    return;
  }
  const form = new FormData();
  form.append('file', file);
  const response = await fetch(`/api/case/${encodeURIComponent(caseId)}/upload?field=${encodeURIComponent(key)}`, { method: 'POST', body: form });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) throw Object.assign(new Error(data.message), { status: 401 });
  if (!response.ok) {
    fileMessages[key] = data.message || 'That file could not be attached.';
  } else {
    state.draft.files = data.files;
    if (data.expiresAt) watchSession(data.expiresAt);
  }
  renderWizard();
  document.getElementById('file-' + key)?.focus({ preventScroll: true });
}

main.addEventListener('submit', event => {
  event.preventDefault();
  if (event.target.id === 'access-form') {
    const formData = new FormData(event.target);
    run(async () => {
      if (stage === 0) {
        email = String(formData.get('email') || '').trim();
        try {
          const fields = registering ? {
            firstname: String(formData.get('firstname') || '').trim(),
            lastname: String(formData.get('lastname') || '').trim(),
          } : {};
          const result = await api(registering ? 'auth/register' : 'auth/start', { email, turnstileToken, ...fields });
          showCodeEntry(result.challenge);
        } catch (error) {
          if (turnstileWidget !== undefined) window.turnstile?.reset?.(turnstileWidget);
          turnstileToken = '';
          throw error;
        }
        return;
      }
      const result = await api('auth/verify', { challenge, code: String(formData.get('code') || '').trim() });
      clearTimeout(resendTimer);
      accessNote = '';
      stage = 0;
      const resumeId = recovery?.id;
      cases = result.cases;
      const match = resumeId && cases.find(item => item.id === resumeId);
      if (match) {
        await openCase(match.id);
        if (recovery?.id === state.engagement.id && !state.receipt) {
          if (recovery.revision === state.draft.revision) {
            answers = recovery.answers;
            step = recovery.step;
            dirty = true;
            recovery = undefined;
            renderWizard(true);
          } else {
            status('A newer draft is saved. Review your unsaved changes below before adding them to the current draft.', 'info', true);
          }
        }
        return;
      }
      recovery = undefined;
      await showCases(cases);
    });
    return;
  }

  if (event.target.id === 'owner-intake-form') {
    const form = event.target;
    const action = event.submitter?.dataset.ownerAction === 'draft' ? 'draft' : 'submit';
    const values = Object.fromEntries(new FormData(form));
    run(async () => {
      try {
        const result = await api('owner-intake/' + action, { answers: values, revision: ownerIntake.draft.revision });
        renderOwnerIntake(result.intake, action === 'submit');
        if (action === 'draft') status('Draft saved.', 'info', true);
      } catch (error) {
        if (!error.details?.errors) throw error;
        status(error.message);
        for (const [key, message] of Object.entries(error.details.errors)) {
          const input = document.getElementById('owner-' + key);
          const hint = document.getElementById('owner-error-' + key);
          if (!input || !hint) continue;
          input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-describedby', hint.id);
          hint.textContent = message;
          hint.hidden = false;
        }
        document.getElementById('owner-' + Object.keys(error.details.errors)[0])?.focus();
      }
    });
    return;
  }

  if (event.target.id !== 'flow-form') return;
  const invalid = validateStep(step, state.engagement, answers);
  if (Object.keys(invalid).length) {
    showErrors(invalid);
    return;
  }
  run(async () => {
    await save(Math.min(step + 1, 5), { advance: step < 5, submit: step === 5 });
    renderWizard(true);
  });
});

const conditional = new Set([
  'propertyOccupancy', 'inspectionOwnerAttending', 'inspectionAlarmPresent', 'propertyLawnCare',
  'propertyHasAssociation', 'propertyAssociationApprovalRequired', 'propertyAssociationApprovalStatus',
]);
main.addEventListener('input', event => {
  const ownerField = event.target.closest('#owner-intake-form [aria-invalid]');
  if (ownerField) {
    document.getElementById(ownerField.getAttribute('aria-describedby')).hidden = true;
    ownerField.removeAttribute('aria-invalid');
    ownerField.removeAttribute('aria-describedby');
  }
  const field = event.target;
  if (mode !== 'wizard' || !field.name || !field.closest('#flow-form')) return;
  answers[field.name] = field.type === 'checkbox' ? (field.checked ? 'Yes' : '') : field.value;
  dirty = true;
  if (errors[field.name]) {
    delete errors[field.name];
    field.removeAttribute('aria-invalid');
    const error = document.getElementById('error-' + field.name);
    const messages = error?.closest('.field-messages');
    error?.remove();
    if (messages && !messages.children.length) messages.remove();
    const hint = document.getElementById('hint-' + field.name);
    if (hint) field.setAttribute('aria-describedby', hint.id);
    else field.removeAttribute('aria-describedby');
  }
});

main.addEventListener('change', event => {
  const field = event.target;
  if (mode === 'wizard' && field.dataset.upload && field.files?.[0]) {
    const [file] = field.files;
    run(() => upload(field.dataset.upload, file));
    return;
  }
  if (mode === 'wizard' && conditional.has(field.name)) {
    renderWizard();
    document.getElementById(field.name)?.focus({ preventScroll: true });
  }
});

main.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button || busy) return;
  const { action, key } = button.dataset;
  if (action === 'auth-back' || action === 'register') {
    stage = 0;
    registering = action === 'register';
    challenge = undefined;
    accessNote = '';
    route(registering ? '/register' : '/');
    renderAuth(true);
  } else if (action === 'resend-code') {
    if (Date.now() < resendAt) return;
    run(async () => {
      try {
        const result = await api('auth/resend', { challenge });
        showCodeEntry(result.challenge, 'We requested another code. Use the newest email.');
      } catch (error) {
        if (error.status === 429 && error.retryAfter) resendAt = Date.now() + error.retryAfter * 1000;
        throw error;
      }
    });
  } else if (action === 'start-owner-intake') {
    run(async () => {
      const result = await api('owner-intake/start', {});
      renderOwnerIntake(result.intake);
    });
  } else if (action === 'correction') {
    answers[key] = answers[key] === 'Yes' ? '' : 'Yes';
    dirty = true;
    renderWizard();
    main.querySelector(`[data-action="correction"][data-key="${key}"]`)?.focus();
  } else if (action === 'remove-file') {
    run(async () => {
      const data = await api(`case/${encodeURIComponent(caseId)}/remove-file`, { fileId: button.dataset.file });
      state.draft.files = data.files;
      fileMessages[key] = '';
      renderWizard();
      document.getElementById('file-' + key)?.focus({ preventScroll: true });
    });
  } else if (action === 'discard-recovery') {
    recovery = undefined;
    renderWizard();
    status('Previous unsaved changes dismissed.', 'info', true);
  } else if (action === 'open-case') {
    run(() => openCase(button.dataset.case));
  } else if (action === 'switch') {
    run(async () => {
      if (dirty && !state.receipt) await save(step);
      state = undefined;
      cases = (await api('cases')).cases;
      renderChooser(true);
    });
  } else if (action === 'go') {
    run(async () => {
      await save(Number(button.dataset.step));
      renderWizard(true);
    });
  } else if (action === 'save-exit' || action === 'exit') {
    run(async () => {
      if (action === 'save-exit') await save(step);
      await api('auth/exit', {});
      exitScreen(action === 'save-exit' ? 'Draft saved. Sign in again with your email to pick up where you left off.' : 'You are signed out.', false);
    });
  }
});

const path = window.location.pathname;
if (path === '/' || path === '/onboarding' || path === '/register') {
  try {
    ({ turnstileSiteKey } = await api('config'));
    if (registering) {
      renderAuth();
    } else try {
      await showCases((await api('cases')).cases, false);
    } catch (error) {
      if (error.status !== 401 && error.status !== 403) accessNote = 'The portal is temporarily unavailable. Try again shortly.';
      renderAuth();
    }
  } catch {
    main.innerHTML = '<article class="message-page"><h1>Portal temporarily unavailable</h1><p class="lead">Refresh this page to try again.</p></article>';
  }
} else {
  renderInfo(path);
}
