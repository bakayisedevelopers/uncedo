'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildAdminFeedCopyPrompt,
  generateAdminFeedCopy,
  sanitizeFeedCopyPayload,
} = require('./adminAiFeedCopy');

test('sanitizeFeedCopyPayload validates inputs and captures full context for batch generation', () => {
  const sanitized = sanitizeFeedCopyPayload({
    targetType: 'question_option_batch',
    serviceContext: {
      serviceId: 'haircut',
      label: 'Haircut',
      categoryName: 'Barber',
      description: 'Precision haircuts at your doorstep.',
    },
    serviceOptionContext: {
      id: 'brush_cut',
      title: 'Brush Cut',
      description: 'Clean uniform brush cut.',
      price: 120,
    },
    dependencyChain: [
      {
        questionId: 'want_dye',
        questionPrompt: 'Do you want dye?',
        selectedAnswers: ['Yes'],
      },
    ],
    precedingQuestions: [
      {
        id: 'hair_wash',
        prompt: 'Include hair wash?',
        type: 'standard',
        answerType: 'enum',
        options: [{ label: 'Yes' }, { label: 'No' }],
      },
    ],
    targetQuestion: {
      id: 'dye_color',
      prompt: 'Color of dye?',
      type: 'dependent',
      answerType: 'enum',
    },
    targetOptions: [
      { optionKey: 'opt_black', value: 'black', label: 'Black', priceAdder: 60 },
      { optionKey: 'opt_blonde', value: 'blonde', label: 'Blonde', priceAdder: 90 },
    ],
  });

  assert.equal(sanitized.targetType, 'question_option_batch');
  assert.equal(sanitized.serviceOptionContext.title, 'Brush Cut');
  assert.equal(sanitized.dependencyChain.length, 1);
  assert.equal(sanitized.precedingQuestions.length, 1);
  assert.equal(sanitized.targetOptions.length, 2);

  const prompt = buildAdminFeedCopyPrompt(sanitized);
  assert.match(prompt, /Brush Cut/);
  assert.match(prompt, /Do you want dye\?/);
  assert.match(prompt, /Include hair wash\?/);
  assert.match(prompt, /Color of dye\?/);
});

test('generateAdminFeedCopy maps AI JSON items back to targetOptions cleanly', async () => {
  const capturedCalls = [];
  const fakeClient = {
    models: {
      generateContent: async (args) => {
        capturedCalls.push(args);
        return {
          text: JSON.stringify({
            items: [
              {
                optionKey: 'opt_blonde',
                feedTitle: 'Blonde-Dyed Brush Cut',
                feedDescription: 'A sharp brush cut finished with bold blonde hair dye.',
              },
              {
                optionKey: 'opt_black',
                feedTitle: 'Black-Dyed Brush Cut',
                feedDescription: 'A clean brush cut with rich black hair dye.',
              },
            ],
          }),
        };
      },
    },
  };

  const result = await generateAdminFeedCopy({
    targetType: 'question_option_batch',
    serviceContext: { label: 'Haircut', categoryName: 'Barber' },
    serviceOptionContext: { id: 'brush_cut', title: 'Brush Cut', price: 120 },
    dependencyChain: [{ questionId: 'want_dye', questionPrompt: 'Do you want dye?', selectedAnswers: ['Yes'] }],
    targetQuestion: { id: 'dye_color', prompt: 'Color of dye?', type: 'dependent', answerType: 'enum' },
    targetOptions: [
      { optionKey: 'opt_black', value: 'black', label: 'Black' },
      { optionKey: 'opt_blonde', value: 'blonde', label: 'Blonde' },
    ],
    client: fakeClient,
  });

  assert.equal(capturedCalls.length, 1);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].optionKey, 'opt_black');
  assert.equal(result.items[0].feedTitle, 'Black-Dyed Brush Cut');
  assert.equal(result.items[0].feedDescription, 'A clean brush cut with rich black hair dye.');
  assert.equal(result.items[1].optionKey, 'opt_blonde');
  assert.equal(result.items[1].feedTitle, 'Blonde-Dyed Brush Cut');
});

test('generateAdminFeedCopy supports service_option target without question prompt', async () => {
  const fakeClient = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          items: [
            {
              optionKey: 'brush_cut',
              feedTitle: 'Classic Brush Cut',
              feedDescription: 'A crisp, even brush cut shaped cleanly at your home.',
            },
          ],
        }),
      }),
    },
  };

  const result = await generateAdminFeedCopy({
    targetType: 'service_option',
    serviceContext: { label: 'Haircut', categoryName: 'Barber' },
    serviceOptionContext: {
      id: 'brush_cut',
      title: 'Brush Cut',
      description: 'Clean uniform brush cut.',
      price: 120,
    },
    client: {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            items: [
              {
                optionKey: 'brush_cut',
                feedTitle: 'Classic Brush Cut',
                feedDescription: 'A crisp, even brush cut shaped cleanly at your home.',
                requiredTools: ['Clippers', 'clippers', 'Detail trimmer'],
                requiredConsumables: ['Aftershave splash', 'Neck strip'],
              },
            ],
          }),
        }),
      },
    },
  });

  assert.equal(result.targetType, 'service_option');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].feedTitle, 'Classic Brush Cut');
  assert.deepEqual(result.items[0].requiredTools, ['Clippers', 'Detail trimmer']);
  assert.deepEqual(result.items[0].requiredConsumables, ['Aftershave splash', 'Neck strip']);
});

test('generateAdminFeedCopy falls back to Google AI Studio API key when Vertex fails', async () => {
  const calls = [];
  const result = await generateAdminFeedCopy({
    targetType: 'service_option',
    serviceContext: { label: 'Haircut', categoryName: 'Barber' },
    serviceOptionContext: { id: 'brush_cut', title: 'Brush Cut', description: 'Clean uniform brush cut.', price: 120 },
    geminiProjectId: 'test-project-123',
    geminiApiKey: 'ai-studio-key',
    geminiApiModel: 'gemini-3.5-flash-lite',
    clientFactory: () => ({
      models: {
        generateContent: async () => {
          calls.push('vertex');
          const err = new Error('billing hold');
          err.status = 403;
          throw err;
        },
      },
    }),
    apiKeyClientFactory: ({ apiKey }) => {
      assert.equal(apiKey, 'ai-studio-key');
      return {
        models: {
          generateContent: async () => {
            calls.push('ai_studio');
            return {
              text: JSON.stringify({
                items: [{
                  optionKey: 'brush_cut',
                  feedTitle: 'Classic Brush Cut',
                  feedDescription: 'A crisp, even brush cut shaped cleanly at your home.',
                }],
              }),
            };
          },
        },
      };
    },
  });

  assert.deepEqual(calls, ['vertex', 'ai_studio']);
  assert.equal(result.items[0].feedTitle, 'Classic Brush Cut');
});
