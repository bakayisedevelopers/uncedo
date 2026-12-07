#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  buildUncedoTemplateCatalogue,
  createMetaTemplateManager,
  getRequiredEnvironment,
} = require('../whatsapp/templateManagement');
const {
  buildHelperNegativeWalletReminderContent,
  resolveNegativeWalletTemplateCandidates,
  selectHelperNegativeWalletTemplate,
} = require('../helperNegativeWalletControl');

function loadFunctionsEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return false;
  if (typeof process.loadEnvFile !== 'function') {
    throw new Error('This script requires Node.js with process.loadEnvFile support.');
  }
  process.loadEnvFile(envPath);
  return true;
}

function parseArguments(argv) {
  const options = {
    live: false,
    helperName: 'Thabo',
    balanceRands: -250,
    helperWebBaseUrl: '',
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--live') {
      options.live = true;
    } else if (arg === '--offline') {
      options.live = false;
    } else if (arg === '--name') {
      options.helperName = String(argv[index + 1] || 'Thabo').trim() || 'Thabo';
      index += 1;
    } else if (arg === '--balance') {
      const parsed = Number(argv[index + 1]);
      if (!Number.isFinite(parsed) || parsed >= 0) {
        throw new Error('--balance must be a negative number in Rands (e.g. -250 or -70).');
      }
      options.balanceRands = parsed;
      index += 1;
    } else if (arg === '--url') {
      options.helperWebBaseUrl = String(argv[index + 1] || '').trim();
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function printHelp() {
  return [
    'Check which WhatsApp template should be used for outside-24h helper negative-wallet reminders.',
    '',
    '  node scripts/check-whatsapp-template.js [--offline | --live] [--balance -250] [--name Thabo]',
    '',
    '  --offline   Inspect local functions/.env APPROVED_TEMPLATE_NAMES and catalogue (default, no network call).',
    '  --live      Query Meta Graph API for live APPROVED templates on the configured WABA.',
    '  --balance   Sample negative balance in Rands for message preview (default: -250).',
    '  --name      Sample helper first name (default: Thabo).',
  ].join('\n');
}

function extractTemplateBodyText(template) {
  const components = Array.isArray(template?.components) ? template.components : [];
  const body = components.find((item) => String(item?.type || '').toUpperCase() === 'BODY');
  return String(body?.text || '');
}

async function runCheck({
  argv = process.argv.slice(2),
  env = process.env,
  output = process.stdout,
} = {}) {
  const options = parseArguments(argv);
  if (options.help) {
    output.write(`${printHelp()}\n`);
    return null;
  }

  const languageCode = String(env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim() || 'en_US';
  const catalogue = buildUncedoTemplateCatalogue({ languageCode });
  const envApprovedNames = String(env.APPROVED_TEMPLATE_NAMES || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  let mode = 'local-env-and-catalogue';
  let liveTemplates = [];
  let approvedTemplateNames = envApprovedNames;

  if (options.live) {
    const credentials = getRequiredEnvironment(env);
    const manager = createMetaTemplateManager(credentials);
    liveTemplates = await manager.listTemplates();
    mode = 'live-meta-waba';
    approvedTemplateNames = liveTemplates
      .filter((tpl) => String(tpl?.status || '').toUpperCase() === 'APPROVED')
      .map((tpl) => String(tpl.name || '').trim())
      .filter(Boolean);
  }

  const baseUrl = options.helperWebBaseUrl
    || String(env.WHATSAPP_HELPER_WEB_BASE_URL || env.HELPER_WEB_BASE_URL || 'https://uncedo-helpers.bakayise.com').trim();
  const balanceMinor = Math.round(options.balanceRands * 100);
  const content = buildHelperNegativeWalletReminderContent({
    firstName: options.helperName,
    balanceMinor,
    helperWebBaseUrl: baseUrl,
  });

  const candidates = resolveNegativeWalletTemplateCandidates(env);
  const selection = selectHelperNegativeWalletTemplate({
    approvedTemplateNames,
    env,
    content,
  });

  const sourceList = liveTemplates.length ? liveTemplates : catalogue;
  const evaluatedTemplates = sourceList.map((tpl) => {
    const name = String(tpl.name || '');
    const candidateInfo = candidates.find((c) => c.templateName === name);
    const liveStatus = liveTemplates.length
      ? String(tpl.status || 'UNKNOWN').toUpperCase()
      : (approvedTemplateNames.includes(name) ? 'APPROVED_IN_ENV' : 'NOT_LISTED_IN_ENV');
    return {
      name,
      category: String(tpl.category || '').toUpperCase(),
      language: String(tpl.language || ''),
      status: liveStatus,
      selected: selection.selected?.templateName === name,
      priorityRole: candidateInfo?.role || 'not_targeted_for_wallet_debt_reminder',
      reason: candidateInfo?.rationale || String(tpl.purpose || 'Used for another workflow.'),
      bodyText: extractTemplateBodyText(tpl),
    };
  });

  const report = {
    mode,
    paymentsUrl: content.paymentsUrl,
    sampleBalanceRands: options.balanceRands,
    recommendedTemplate: selection.selected
      ? {
          templateName: selection.selected.templateName,
          languageCode: selection.selected.languageCode,
          kind: selection.selected.kind,
          reason: selection.selected.reason,
        }
      : null,
    inside24hWindowPreview: content.whatsappText,
    outside24hWindowPreview: selection.selected?.renderedPreview || null,
    outside24hWindowComponents: selection.selected?.components || null,
    evaluatedTemplates,
  };

  output.write(`${JSON.stringify(report, null, 2)}\n`);
  return report;
}

if (require.main === module) {
  try {
    loadFunctionsEnv();
    runCheck().catch((error) => {
      const safeError = error?.toSafeJSON ? error.toSafeJSON() : { message: String(error?.message || 'Template check failed.') };
      process.stderr.write(`${JSON.stringify(safeError)}\n`);
      process.exitCode = 1;
    });
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ message: String(error?.message || 'Template check failed.') })}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  loadFunctionsEnv,
  parseArguments,
  printHelp,
  runCheck,
};
