import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { Tasks } from '@captcha-solver-api/javascript-sdk';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'playwright-examples-'));
let sequence = 0;
after(() => {
  const inside = relative(tmpdir(), temporary);
  assert(
    inside && !inside.startsWith('..') && basename(temporary).startsWith('playwright-examples-')
  );
  rmSync(temporary, { recursive: true, force: true });
});

/** Execute an actual example with a synthetic key and an entirely intercepted test transport. */
function run(file, fixture) {
  const env = {};
  for (const key of [
    'PATH',
    'Path',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'CI',
    'PLAYWRIGHT_BROWSERS_PATH'
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const traceFile = join(temporary, `${++sequence}.json`);
  Object.assign(
    env,
    {
      CAPTCHA_API_KEY: 'FIXTURE_KEY',
      HEADLESS: 'true',
      FRIENDLY_CAPTCHA_V2_TARGET_URL: 'https://friendly.fixture.test/demo',
      EXAMPLE_FIXTURE: JSON.stringify(fixture),
      EXAMPLE_TRACE: traceFile
    },
    fixture.env
  );
  rmSync(traceFile, { force: true });
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(join(root, 'test/standalone-preload.js')).href,
      join(root, 'examples', file)
    ],
    { cwd: root, env, encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024 }
  );
  assert.ifError(result.error);
  assert.equal(
    result.status,
    fixture.expectedStatus ?? 0,
    'Unexpected example exit status: ' + result.stderr
  );
  assert(existsSync(traceFile), 'Test preload did not produce a fresh trace');
  return { ...result, trace: JSON.parse(readFileSync(traceFile, 'utf8')) };
}

const friendly = {
  browser: true,
  type: 'FriendlyCaptchaTaskProxyless',
  solution: { token: 'TEST_V2_TOKEN' }
};
test('Friendly v2 runs end to end on a hidden demo mount with one SDK task', () => {
  const result = run('friendly-captcha-v2.js', friendly);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.trace.errors, []);
  assert.equal(result.trace.closed, true);
  assert.equal(result.trace.sdkFetched, false);
  assert.equal(result.trace.blocked, 1);
  assert.deepEqual(
    result.trace.requests.map((x) => x.endpoint),
    ['/createTask', '/getTaskResult', '/getTaskResult']
  );
  assert.deepEqual(result.trace.requests[0].payload.task, {
    type: 'FriendlyCaptchaTaskProxyless',
    websiteURL: 'https://friendly.fixture.test/demo',
    websiteKey: 'EXTRACTED_V2_KEY',
    version: 'v2'
  });
  assert.deepEqual(result.trace.form, {
    values: ['TEST_V2_TOKEN'],
    events: ['input', 'change'],
    widgetLoaded: false,
    simulationStarted: false
  });
  assert.match(result.stdout, /token delivered to the form; server acceptance is not checked/);
});

for (const variant of ['custom', 'delayed']) {
  test(`Friendly v2 supports ${variant} integration`, () => {
    const result = run('friendly-captcha-v2.js', { ...friendly, [variant]: true });
    assert.deepEqual(result.trace.errors, []);
    assert.equal(result.trace.closed, true);
    assert.equal(result.trace.sdkFetched, false);
    assert.equal(result.trace.blocked, 1);
    assert.deepEqual(result.trace.form.values, ['TEST_V2_TOKEN']);
  });
}

for (const [label, changes, error, calls] of [
  ['changed configuration', { missingKey: true }, /configuration could not be extracted/, 0],
  ['loaded widget', { loaded: true }, /SDK was not blocked/, 0],
  ['missing form', { noForm: true }, /demo form is missing/, 0],
  ['API failure', { failure: 'api' }, /ERROR_CAPTCHA_UNSOLVABLE/, 1],
  ['polling failure', { failure: 'poll' }, /ERROR_CAPTCHA_UNSOLVABLE/, 2],
  ['empty token', { solution: { token: '' } }, /empty Friendly Captcha token/, 3],
  ['disabled field', { disabled: true }, /missing from the form data/, 3]
]) {
  test(`Friendly v2 reports ${label} without claiming success`, () => {
    const result = run('friendly-captcha-v2.js', { ...friendly, ...changes });
    assert.match(result.trace.errors.join('\n'), error);
    assert.equal(result.trace.requests.length, calls);
    assert.equal(
      result.trace.requests.filter((x) => x.endpoint === '/createTask').length,
      calls ? 1 : 0
    );
    assert.equal(result.trace.closed, true);
    assert.doesNotMatch(result.stdout, /Page confirmation:/);
  });
}

const imageCases = [
  ['image-to-text.js', 'ImageToTextTask', { text: 'hgmhn' }, { body: 'text-captcha.png' }],
  [
    'coordinates.js',
    'CoordinatesTask',
    { coordinates: [{ x: 110, y: 90 }] },
    { body: 'coordinates-captcha.png' }
  ],
  [
    'yandex-smartcaptcha-image.js',
    'SmartCaptchaTask',
    { coordinates: [{ x: 10, y: 20 }] },
    { image: 'yandex-smartcaptcha-main.png', imgInstructions: 'yandex-smartcaptcha-task.png' }
  ],
  [
    'yandex-smartcaptcha-kaleidoscope.js',
    'PazlCaptchaTask',
    '8',
    { image: 'yandex-smartcaptcha-kaleidoscope.jpg' }
  ]
];
for (const [file, type, solution, assets] of imageCases) {
  test(`${file} sends the current dedicated SDK task and paired image bytes`, () => {
    const result = run(file, { type, solution });
    assert.deepEqual(result.trace.errors, []);
    assert.deepEqual(
      result.trace.requests.map((x) => x.endpoint),
      ['/createTask', '/getTaskResult', '/getTaskResult']
    );
    const task = result.trace.requests[0].payload.task;
    for (const [field, asset] of Object.entries(assets)) {
      assert.equal(task[field], readFileSync(join(root, 'assets', asset)).toString('base64'));
    }
    if (file.startsWith('yandex-smartcaptcha')) assert.equal(task.body, undefined);
    if (type === 'PazlCaptchaTask') assert.equal(JSON.parse(task.task).length, 56);
    assert(
      result.trace.prints.some(
        (args) =>
          JSON.stringify(args[0]) ===
          JSON.stringify(solution.coordinates ?? solution.text ?? solution)
      )
    );
  });
}

test('balance uses getBalance without creating a CAPTCHA task', () => {
  const result = run('balance.js', { solution: 12.34 });
  assert.deepEqual(result.trace.errors, []);
  assert.deepEqual(
    result.trace.requests.map((x) => x.endpoint),
    ['/getBalance']
  );
  assert.deepEqual(result.trace.prints, [[12.34]]);
});

test('all current SDK proxyless and image task classes are represented', () => {
  const used = new Set();
  for (const file of readdirSync(join(root, 'examples')).filter((file) => file.endsWith('.js'))) {
    const source = readFileSync(join(root, 'examples', file), 'utf8');
    for (const match of source.matchAll(/new Tasks\.(?<name>\w+)\(/g)) {
      assert.equal(typeof Tasks[match.groups.name], 'function', `${file}: unknown SDK class`);
      used.add(match.groups.name);
    }
  }
  const images = [
    'CoordinatesTask',
    'ImageToText',
    'YandexSmartCaptchaImageTask',
    'YandexSmartCaptchaKaleidoscopeTask'
  ];
  const expected = Object.keys(Tasks).filter(
    (name) => name.endsWith('Proxyless') || images.includes(name)
  );
  assert.deepEqual([...used].sort(), expected.sort());
});

test('all examples and environment settings are documented and runnable', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const template = readFileSync(join(root, '.env.example'), 'utf8');
  const scripts = Object.values(
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
  );
  for (const file of readdirSync(join(root, 'examples')).filter((file) => file.endsWith('.js'))) {
    assert(readme.includes(`(examples/${file})`), `${file}: missing README entry`);
    assert(
      scripts.some((command) => command.endsWith(`examples/${file}`)),
      `${file}: missing npm command`
    );
    const source = readFileSync(join(root, 'examples', file), 'utf8');
    for (const match of source.matchAll(/process\.env\.(?<name>[A-Z_0-9]+)/g)) {
      assert(
        template.includes(`${match.groups.name}=`),
        `${file}: missing environment template setting`
      );
    }
  }
});

test('Kaleidoscope retains the SDK capture and its matching rotation steps', () => {
  const image = readFileSync(join(root, 'assets/yandex-smartcaptcha-kaleidoscope.jpg'));
  assert.equal(
    createHash('sha256').update(image).digest('hex'),
    'ee6506771bf04f0b22beca1cfe4ead9187dbe5be7572465b51895bb96cf73d0e'
  );
  const result = run('yandex-smartcaptcha-kaleidoscope.js', {
    type: 'PazlCaptchaTask',
    solution: '8'
  });
  assert.deepEqual(result.trace.errors, []);
  assert.equal(
    result.trace.requests[0].payload.task.task,
    '[7,15,14,0,11,6,6,0,11,15,6,10,1,14,3,12,9,0,15,1,5,1,8,11,12,11,0,12,1,10,1,4,14,6,10,6,10,8,3,0,5,9,7,8,0,3,8,0,9,12,12,11,3,0,8,10]'
  );
});

test('standalone harness rejects a failed process after it printed a correct result', () => {
  assert.throws(
    () => run('balance.js', { solution: 12.34, exitCode: 1 }),
    /Unexpected example exit status/
  );
});

test('Friendly v2 rejects a missing target before starting Chromium or a task', () => {
  const result = run('friendly-captcha-v2.js', {
    ...friendly,
    env: { FRIENDLY_CAPTCHA_V2_TARGET_URL: '' },
    expectedStatus: 1
  });
  assert.match(result.stderr, /Set FRIENDLY_CAPTCHA_V2_TARGET_URL/);
  assert.deepEqual(result.trace.requests, []);
  assert.equal(result.trace.closed, false);
});

test('standalone transport closes Chromium even if capturing the final page fails', () => {
  const result = run('friendly-captcha-v2.js', {
    ...friendly,
    snapshotFailure: true,
    expectedStatus: 1
  });
  assert.match(result.stderr, /Synthetic snapshot failure/);
  assert.equal(result.trace.closed, true);
});
