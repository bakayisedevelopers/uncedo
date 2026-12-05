'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MetaTemplateError,
  buildUncedoTemplateCatalogue,
  classifyTemplateApiError,
  createMetaTemplateManager,
  generateFirebaseConfiguration,
  toPreviewJSON,
  validateExistingTemplate,
  validateTemplateDefinition,
} = require('./templateManagement');
const { main: runCli, parseArguments } = require('../scripts/manage-whatsapp-templates');

const credentials = {
  wabaId: '123456789012345',
  accessToken: 'mock-secret-token',
  graphApiVersion: 'v99.0',
};

test('catalogue includes contracts for OTP, offers, support, lifecycle, cash, marketing offer, case notice, and admin outreach', () => {
  const catalogue = buildUncedoTemplateCatalogue({ languageCode: 'en_US' });
  assert.deepEqual(catalogue.map(({ name }) => name), [
    'uncedo_auth_otp',
    'uncedo_helper_offer',
    'uncedo_support_reply',
    'uncedo_service_update',
    'uncedo_cash_confirmation',
    'uncedo_service_offer',
    'uncedo_case_notice',
    'uncedo_admin_message',
    'uncedo_admin_message_image',
    'uncedo_admin_message_document',
  ]);
  assert.equal(catalogue[0].category, 'AUTHENTICATION');
  assert.equal(catalogue[0].components.at(-1).buttons[0].otp_type, 'COPY_CODE');
  assert.deepEqual(catalogue[1].senderContract.quickReplyButtons, ['Accept', 'Decline']);
  assert.equal(catalogue[1].components.at(-1).buttons.length, 2);
  assert.equal(catalogue[4].senderContract.bodyParameterCount, 2);
  assert.deepEqual(catalogue[4].senderContract.quickReplyButtons, []);
  assert.equal(catalogue[5].category, 'MARKETING');
  assert.equal(catalogue[5].senderContract.headerFormat, 'IMAGE');
  assert.equal(catalogue[5].senderContract.bodyParameterCount, 5);
  assert.deepEqual(catalogue[5].senderContract.quickReplyButtons, ['Book now']);
  assert.equal(catalogue[6].category, 'UTILITY');
  assert.equal(catalogue[6].senderContract.bodyParameterCount, 3);
  assert.equal(catalogue[8].senderContract.headerFormat, 'IMAGE');
  assert.equal(catalogue[9].senderContract.headerFormat, 'DOCUMENT');
  for (const template of catalogue) assert.equal(validateTemplateDefinition(template).valid, true);
});

test('cash template instructions match the helper text command without adding unsupported buttons', () => {
  const cash = buildUncedoTemplateCatalogue().find(({ name }) => name === 'uncedo_cash_confirmation');
  const body = cash.components[0].text;
  assert.match(body, /\{\{1\}\}.*\{\{2\}\}/);
  assert.match(body, /cash received request/);
  assert.match(body, /cash not received request/);
  assert.equal(cash.components.some(({ type }) => type === 'BUTTONS'), false);
});

test('definition validation rejects wrong language, parameter order, and helper button order', () => {
  assert.throws(() => buildUncedoTemplateCatalogue({ languageCode: 'EN-us' }), /language code/);
  const [auth, offer] = buildUncedoTemplateCatalogue();
  assert.throws(() => validateTemplateDefinition({ ...auth, language: 'invalid' }), /language code/);
  assert.throws(() => validateTemplateDefinition({
    ...offer,
    components: [
      { ...offer.components[0], text: 'New request {{2}} costs {{1}}.' },
      offer.components[1],
    ],
  }), /parameter ordering/);
  assert.throws(() => validateTemplateDefinition({
    ...offer,
    components: [offer.components[0], {
      type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Decline' }, { type: 'QUICK_REPLY', text: 'Accept' }],
    }],
  }), /button order/);
});

test('definition validation rejects body variables at the first or last position', () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const support = catalogue.find(({ name }) => name === 'uncedo_support_reply');
  const serviceUpdate = catalogue.find(({ name }) => name === 'uncedo_service_update');
  assert.throws(() => validateTemplateDefinition({
    ...support,
    components: [{ ...support.components[0], text: 'Uncedo update: {{1}}' }],
  }), /cannot start or end/);
  assert.throws(() => validateTemplateDefinition({
    ...serviceUpdate,
    components: [{ ...serviceUpdate.components[0], text: '{{1}} update {{2}}' }],
  }), /cannot start or end/);
});

test('existing template compatibility validates approval payload structure, OTP button, and quick replies', () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const authResult = validateExistingTemplate({
    ...catalogue[0], status: 'APPROVED',
  }, catalogue[0]);
  assert.equal(authResult.compatible, true);
  const offerResult = validateExistingTemplate({
    ...catalogue[1], status: 'APPROVED',
  }, catalogue[1]);
  assert.equal(offerResult.compatible, true);
  const wrongOffer = validateExistingTemplate({
    ...catalogue[1],
    components: [catalogue[1].components[0], {
      type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Decline' }, { type: 'QUICK_REPLY', text: 'Accept' }],
    }],
  }, catalogue[1]);
  assert.equal(wrongOffer.compatible, false);
  assert.ok(wrongOffer.errors.includes('button_0'));
});

test('existing template compatibility validates Meta COPY_CODE URL format and image header templates', () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const authMetaFormat = validateExistingTemplate({
    name: 'uncedo_auth_otp',
    language: 'en_US',
    category: 'AUTHENTICATION',
    status: 'APPROVED',
    components: [
      { type: 'BODY', text: '*{{1}}* is your verification code.' },
      { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Copy code', url: 'https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code=otp{{1}}' }] },
    ],
  }, catalogue[0]);
  assert.equal(authMetaFormat.compatible, true);

  const marketingOffer = validateExistingTemplate({
    ...catalogue[5], status: 'APPROVED',
  }, catalogue[5]);
  assert.equal(marketingOffer.compatible, true);

  const missingHeader = validateExistingTemplate({
    ...catalogue[5],
    components: catalogue[5].components.filter((c) => c.type !== 'HEADER'),
  }, catalogue[5]);
  assert.equal(missingHeader.compatible, false);
  assert.ok(missingHeader.errors.includes('header_component'));
});

test('preview is JSON and explicitly states that it performs no Meta request', () => {
  const preview = JSON.parse(toPreviewJSON(buildUncedoTemplateCatalogue()));
  assert.equal(preview.mode, 'preview-only');
  assert.match(preview.note, /No Meta endpoint was contacted/);
  assert.equal(preview.templates.length, 10);
});

test('CLI preview needs no cloud credentials and approval submission requires an exact target WABA', async () => {
  let output = '';
  await runCli(['--preview'], {}, { write: (value) => { output += value; } });
  assert.equal(JSON.parse(output).templates.length, 10);
  const parsed = parseArguments(['--submit', '--approve-template', 'uncedo_helper_offer', '--confirm-waba', '123456789012345']);
  assert.equal(parsed.mode, 'submit');
  assert.deepEqual(parsed.approvedNames, ['uncedo_helper_offer']);
  assert.equal(parsed.confirmWaba, '123456789012345');
  assert.throws(() => parseArguments(['--submit', '--approve-template']), /exact template name/);
});

test('template listing handles cursor pagination and keeps the bearer token out of URLs', async () => {
  const requests = [];
  const manager = createMetaTemplateManager({
    ...credentials,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      const page = requests.length === 1
        ? { data: [{ name: 'one', status: 'APPROVED' }], paging: { next: 'opaque-next', cursors: { after: 'cursor-1' } } }
        : { data: [{ name: 'two', status: 'PENDING' }] };
      return { ok: true, status: 200, json: async () => page };
    },
  });
  const result = await manager.listTemplates({ pageSize: 1 });
  assert.deepEqual(result.map(({ name }) => name), ['one', 'two']);
  assert.match(requests[0].url, /\/v99\.0\/123456789012345\/message_templates/);
  assert.match(requests[1].url, /after=cursor-1/);
  assert.doesNotMatch(requests[0].url, /mock-secret-token/);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer mock-secret-token');
});

test('GET listing retries a rate limit using bounded backoff', async () => {
  let calls = 0;
  const delays = [];
  const manager = createMetaTemplateManager({
    ...credentials,
    sleep: async (ms) => delays.push(ms),
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return {
        ok: false, status: 429, headers: { get: () => '2' },
        json: async () => ({ error: { code: 613, message: 'do not expose this response text' } }),
      };
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    },
  });
  assert.deepEqual(await manager.listTemplates(), []);
  assert.equal(calls, 2);
  assert.deepEqual(delays, [2000]);
});

test('Meta errors are sanitized and never include credentials or raw provider messages', async () => {
  const manager = createMetaTemplateManager({
    ...credentials,
    fetchImpl: async () => ({
      ok: false, status: 403, headers: { get: () => null },
      json: async () => ({ error: { code: 10, error_subcode: 2, message: 'mock-secret-token leaked by provider', fbtrace_id: 'trace-1' } }),
    }),
  });
  await assert.rejects(manager.listTemplates(), (error) => {
    assert.ok(error instanceof MetaTemplateError);
    assert.equal(JSON.stringify(error.toSafeJSON()).includes('mock-secret-token'), false);
    assert.equal(JSON.stringify(error.toSafeJSON()).includes('leaked by provider'), false);
    assert.equal(error.metaCode, '10');
    assert.equal(error.category, 'permission_or_asset_access');
    return true;
  });
});

test('template diagnostics distinguish token, permission, Graph API version, template, and network failures', async () => {
  assert.equal(classifyTemplateApiError(401, 190).category, 'oauth_token');
  assert.equal(classifyTemplateApiError(403, 10).category, 'permission_or_asset_access');
  assert.equal(classifyTemplateApiError(400, 12).category, 'graph_api_version');
  assert.equal(classifyTemplateApiError(400, 100).category, 'template_request');

  const manager = createMetaTemplateManager({
    ...credentials,
    maxRetries: 0,
    fetchImpl: async () => { throw Object.assign(new Error('private URL/token details'), { cause: { code: 'ECONNREFUSED' } }); },
  });
  await assert.rejects(manager.listTemplates(), (error) => {
    const safe = error.toSafeJSON();
    assert.equal(safe.category, 'network');
    assert.equal(safe.networkCode, 'ECONNREFUSED');
    assert.doesNotMatch(JSON.stringify(safe), /private URL|token details|mock-secret-token/);
    return true;
  });
});

test('submission requires explicit exact-name approval and submits only approved missing templates', async () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const requests = [];
  const manager = createMetaTemplateManager({
    ...credentials,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (options.method === 'GET') return { ok: true, status: 200, json: async () => ({ data: [] }) };
      return { ok: true, status: 200, json: async () => ({ id: 'template-id-1', status: 'PENDING' }) };
    },
  });
  await assert.rejects(manager.submitMissingTemplates({ catalogue }), /Explicit approval/);
  const results = await manager.submitMissingTemplates({
    catalogue,
    approvedTemplateNames: ['uncedo_helper_offer'],
    existingTemplates: [],
  });
  assert.equal(results.find(({ name }) => name === 'uncedo_helper_offer').outcome, 'submitted');
  assert.equal(results.filter(({ outcome }) => outcome === 'submitted').length, 1);
  const post = requests.find(({ options }) => options.method === 'POST');
  assert.ok(post);
  assert.equal(post.options.headers.Authorization, 'Bearer mock-secret-token');
  const payload = JSON.parse(post.options.body);
  assert.equal(payload.name, 'uncedo_helper_offer');
  assert.deepEqual(payload.components[1].buttons.map(({ text }) => text), ['Accept', 'Decline']);
});

test('submission never duplicates or silently replaces existing rejected/incompatible templates', async () => {
  const catalogue = buildUncedoTemplateCatalogue();
  let postCount = 0;
  const manager = createMetaTemplateManager({
    ...credentials,
    fetchImpl: async (_url, options) => {
      if (options.method === 'POST') postCount += 1;
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    },
  });
  const results = await manager.submitMissingTemplates({
    catalogue,
    approvedTemplateNames: ['uncedo_service_update'],
    existingTemplates: [{
      name: 'uncedo_service_update', language: 'en_US', status: 'REJECTED', category: 'UTILITY',
      components: catalogue[3].components,
    }],
  });
  assert.equal(results.find(({ name }) => name === 'uncedo_service_update').outcome, 'existing-rejected');
  assert.equal(postCount, 0);
});

test('Firebase config output includes only compatible approved templates', () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const existing = [
    { ...catalogue[0], status: 'APPROVED' },
    { ...catalogue[1], status: 'APPROVED' },
    { ...catalogue[2], status: 'PENDING' },
    { ...catalogue[3], status: 'APPROVED' },
    { ...catalogue[4], status: 'APPROVED' },
  ];
  const generated = generateFirebaseConfiguration(catalogue, existing);
  assert.deepEqual(generated.approvedNames, ['uncedo_auth_otp', 'uncedo_cash_confirmation', 'uncedo_helper_offer', 'uncedo_service_update']);
  assert.match(generated.text, /^APPROVED_TEMPLATE_NAMES=uncedo_auth_otp,uncedo_cash_confirmation,uncedo_helper_offer,uncedo_service_update$/m);
  assert.match(generated.text, /^WHATSAPP_TEMPLATE_PAYMENT_REQUIRED_NAME=uncedo_service_update$/m);
  assert.match(generated.text, /^WHATSAPP_SUPPORT_REPLY_TEMPLATE_NAME=$/m);
  assert.doesNotMatch(generated.text, /uncedo_support_reply/);
});

test('Firebase config accepts Meta-reclassified MARKETING approval for UTILITY templates and emits all service update bindings', () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const supportTemplate = catalogue.find(({ name }) => name === 'uncedo_support_reply');
  const serviceUpdateTemplate = catalogue.find(({ name }) => name === 'uncedo_service_update');
  const generated = generateFirebaseConfiguration(catalogue, [
    { ...supportTemplate, category: 'MARKETING', status: 'APPROVED' },
    { ...serviceUpdateTemplate, category: 'MARKETING', status: 'APPROVED' },
  ]);
  assert.deepEqual(generated.approvedNames, ['uncedo_service_update', 'uncedo_support_reply']);
  assert.match(generated.text, /^WHATSAPP_SUPPORT_REPLY_TEMPLATE_NAME=uncedo_support_reply$/m);
  assert.match(generated.text, /^WHATSAPP_SERVICE_UPDATE_TEMPLATE_NAME=uncedo_service_update$/m);
  assert.match(generated.text, /^WHATSAPP_HELPER_SERVICE_STATUS_TEMPLATE_NAME=uncedo_service_update$/m);
  assert.match(generated.text, /^WHATSAPP_TEMPLATE_PAYMENT_FAILED_NAME=uncedo_service_update$/m);
  assert.match(generated.text, /^WHATSAPP_TEMPLATE_WAITING_CHARGE_STARTED_NAME=uncedo_service_update$/m);
});

test('image header template uploads sample media via Meta Resumable Upload API before submission', async () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const requests = [];
  const manager = createMetaTemplateManager({
    ...credentials,
    fetchImpl: async (url, options) => {
      const target = String(url);
      requests.push({ url: target, method: options.method, body: options.body });
      if (target.includes('/app?fields=id')) return { ok: true, status: 200, json: async () => ({ id: '998877665544332' }) };
      if (target.includes('/998877665544332/uploads')) return { ok: true, status: 200, json: async () => ({ id: 'upload:session123' }) };
      if (target.includes('/upload:session123')) return { ok: true, status: 200, json: async () => ({ h: '4::sample-handle-xyz' }) };
      if (target.includes('/message_templates') && options.method === 'POST') return { ok: true, status: 200, json: async () => ({ id: 'tmpl-mkt-1', status: 'PENDING' }) };
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    },
  });
  const results = await manager.submitMissingTemplates({
    catalogue,
    approvedTemplateNames: ['uncedo_service_offer'],
    existingTemplates: [],
  });
  assert.equal(results.find(({ name }) => name === 'uncedo_service_offer').outcome, 'submitted');
  const templatePost = requests.find((r) => r.url.includes('/message_templates') && r.method === 'POST');
  const payload = JSON.parse(templatePost.body);
  assert.equal(payload.category, 'MARKETING');
  assert.deepEqual(payload.components[0].example, { header_handle: ['4::sample-handle-xyz'] });
});

test('document header template uploads sample PDF via Meta Resumable Upload API before submission', async () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const requests = [];
  const manager = createMetaTemplateManager({
    ...credentials,
    fetchImpl: async (url, options) => {
      const target = String(url);
      requests.push({ url: target, method: options.method, body: options.body });
      if (target.includes('/app?fields=id')) return { ok: true, status: 200, json: async () => ({ id: '998877665544332' }) };
      if (target.includes('/998877665544332/uploads')) return { ok: true, status: 200, json: async () => ({ id: 'upload:pdfsession' }) };
      if (target.includes('/upload:pdfsession')) return { ok: true, status: 200, json: async () => ({ h: '4::sample-pdf-handle' }) };
      if (target.includes('/message_templates') && options.method === 'POST') return { ok: true, status: 200, json: async () => ({ id: 'tmpl-doc-1', status: 'PENDING' }) };
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    },
  });
  const results = await manager.submitMissingTemplates({
    catalogue,
    approvedTemplateNames: ['uncedo_admin_message_document'],
    existingTemplates: [],
  });
  assert.equal(results.find(({ name }) => name === 'uncedo_admin_message_document').outcome, 'submitted');
  const sessionReq = requests.find((r) => r.url.includes('/uploads'));
  assert.match(sessionReq.url, /file_type=application%2Fpdf/);
  const templatePost = requests.find((r) => r.url.includes('/message_templates') && r.method === 'POST');
  const payload = JSON.parse(templatePost.body);
  assert.equal(payload.category, 'UTILITY');
  assert.equal(payload.components[0].format, 'DOCUMENT');
  assert.deepEqual(payload.components[0].example, { header_handle: ['4::sample-pdf-handle'] });
});

test('explicit updateExistingTemplates updates existing approved template components by template ID', async () => {
  const catalogue = buildUncedoTemplateCatalogue();
  const requests = [];
  const manager = createMetaTemplateManager({
    ...credentials,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), method: options.method, body: options.body });
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    },
  });
  const parsed = parseArguments(['--update', '--approve-template', 'uncedo_helper_offer', '--confirm-waba', '123456789012345']);
  assert.equal(parsed.mode, 'update');
  assert.deepEqual(parsed.approvedNames, ['uncedo_helper_offer']);

  const results = await manager.updateExistingTemplates({
    catalogue,
    approvedTemplateNames: ['uncedo_helper_offer'],
    existingTemplates: [{
      id: '1596311961549068',
      name: 'uncedo_helper_offer',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: catalogue[1].components,
    }],
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].outcome, 'updated');
  assert.equal(results[0].id, '1596311961549068');
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/v99\.0\/1596311961549068$/);
  const body = JSON.parse(requests[0].body);
  assert.match(body.components[0].text, /120 seconds/);
});

