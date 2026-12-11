/** Test-only transport for running the actual standalone scripts without external requests. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { CaptchaClient } from '@captcha-solver-api/javascript-sdk';
import { chromium } from 'playwright';

const fixture = JSON.parse(process.env.EXAMPLE_FIXTURE);
const target = 'https://friendly.fixture.test/demo';
const trace = {
  requests: [],
  errors: [],
  prints: [],
  browserRequests: [],
  sdkFetched: false,
  blocked: 0,
  closed: false
};
process.on('exit', () => writeFileSync(process.env.EXAMPLE_TRACE, JSON.stringify(trace)));
if (fixture.exitCode)
  process.on('beforeExit', () => {
    process.exitCode = fixture.exitCode;
  });
const log = console.log;
const error = console.error;
console.log = (...args) => {
  trace.prints.push(args);
  log(...args);
};
console.error = (...args) => {
  trace.errors.push(
    args.map((value) => (value instanceof Error ? value.message : String(value))).join(' ')
  );
  error(...args);
};

let page;
let polls = 0;
const solve = CaptchaClient.prototype.solve;
CaptchaClient.prototype.solve = function (...args) {
  this.pollingInterval = 1;
  return solve.apply(this, args);
};

// Every SDK request is intercepted here. Unknown URLs/keys fail without opening a connection.
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  assert.equal(url.origin, 'https://api.captcha-solver.com');
  const payload = JSON.parse(options.body);
  assert.equal(payload.clientKey, 'FIXTURE_KEY');
  trace.requests.push({ endpoint: url.pathname, payload });
  if (
    fixture.failure === 'api' ||
    (fixture.failure === 'poll' && url.pathname === '/getTaskResult')
  ) {
    return Response.json({
      errorId: 1,
      errorCode: 'ERROR_CAPTCHA_UNSOLVABLE',
      errorDescription: 'Synthetic failure'
    });
  }
  if (url.pathname === '/getBalance') return Response.json({ errorId: 0, balance: '12.34' });
  if (url.pathname === '/createTask') {
    assert.equal(payload.task.type, fixture.type);
    if (fixture.delayed) {
      await page.evaluate(() => window.startDelayedSDK());
      await page.waitForFunction(() => window.delayedSettled);
    }
    return Response.json({ errorId: 0, taskId: 42 });
  }
  assert.equal(url.pathname, '/getTaskResult');
  assert.equal(payload.taskId, 42);
  polls += 1;
  return Response.json(
    polls === 1
      ? { errorId: 0, status: 'processing' }
      : { errorId: 0, status: 'ready', solution: fixture.solution }
  );
};

const launch = chromium.launch.bind(chromium);
chromium.launch = async (options) => {
  assert.equal(fixture.browser, true, 'An image/account example must not launch a browser');
  const browser = await launch({ ...options, headless: true });
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => {
    page = await newPage(...args);
    page.setDefaultTimeout(2500);
    page.on('requestfailed', (request) => {
      if (request.url().includes('/@friendlycaptcha/sdk')) trace.blocked += 1;
    });
    await page.context().route('**/*', (route) => {
      const url = route.request().url();
      trace.browserRequests.push(url);
      if (url === target) return route.fulfill({ contentType: 'text/html', body: html() });
      if (url.includes('/@friendlycaptcha/sdk')) {
        trace.sdkFetched = true;
        return route.fulfill({
          contentType: 'text/javascript',
          body: 'export class FriendlyCaptchaSDK { createWidget() { window.frcWidget = {}; } }'
        });
      }
      throw new Error('Unexpected browser request: ' + url);
    });
    return page;
  };
  const close = browser.close.bind(browser);
  browser.close = async () => {
    try {
      if (fixture.snapshotFailure) throw new Error('Synthetic snapshot failure');
      if (page && !page.isClosed()) {
        trace.form = await page.evaluate(() => {
          const form = document.querySelector('form');
          return {
            values: form ? [...new FormData(form).values()] : [],
            events: window.receivedEvents,
            widgetLoaded: Boolean(window.frcWidget),
            simulationStarted: window.simulationStarted
          };
        });
      }
    } finally {
      await close();
      trace.closed = true;
    }
  };
  return browser;
};

/** Match the real demo's hidden mount and inline programmatic v2 configuration. */
function html() {
  const name = fixture.custom ? 'custom-v2-response' : 'frc-captcha-response';
  const field =
    fixture.custom || fixture.disabled
      ? `<input type="hidden" name="${name}" ${fixture.disabled ? 'disabled' : ''}>`
      : '';
  const mount = `<div hidden><div id="frcMount" data-form-field-name="${name}"></div></div>`;
  const form = fixture.noForm ? mount : `<form>${field}${mount}</form>`;
  return `${form}
    <script>
      window.receivedEvents = []; window.simulationStarted = false;
      window.setCaptchaMode = () => { window.simulationStarted = true; };
      for (const name of ['input', 'change']) document.addEventListener(name, () => receivedEvents.push(name));
      ${fixture.loaded ? 'window.frcWidget = {};' : ''}
      window.startDelayedSDK = () => {
        const script = document.createElement('script'); script.type = 'module';
        script.textContent = document.querySelector('#widget-config').textContent;
        script.onload = script.onerror = () => { window.delayedSettled = true; };
        document.head.appendChild(script);
      };
    </script><script id="widget-config" type="${fixture.delayed ? 'text/rocketlazyloadscript' : 'module'}">
      import { FriendlyCaptchaSDK } from 'https://cdn.fixture.test/npm/@friendlycaptcha/sdk@0.1/+esm';
      const sdk = new FriendlyCaptchaSDK();
      sdk.createWidget({ element: document.getElementById('frcMount'),
        ${fixture.missingKey ? '' : 'sitekey: "EXTRACTED_V2_KEY"'} });
    </script>`;
}
