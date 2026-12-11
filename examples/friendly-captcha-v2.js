import { CaptchaClient, Tasks } from '@captcha-solver-api/javascript-sdk';
import { chromium } from 'playwright';

/**
 * Solve Friendly Captcha v2 without a customer proxy on its official demo.
 * It blocks the widget SDK, reads the page's site key, solves Tasks.FriendlyCaptchaTaskProxyless
 * with CaptchaClient.solve(), and confirms that the returned token is included in the form data.
 *
 * To use another page, adapt SDK blocking, parameter extraction, callbacks, submission and
 * acceptance verification. Token injection and submission are site-specific.
 * The demo does not perform server-side verification of the supplied token.
 *
 * How it works:
 * STEP-01 - Read the target URL and create the SDK client.
 * STEP-02 - Launch Chromium and block the widget SDK before opening the demo.
 * STEP-03 - Extract the site key from the page's v2 configuration.
 * STEP-04 - Create one proxyless v2 task and wait for the SDK solution.
 * STEP-05 - Log the solution and put its token into the v2 response field.
 * STEP-06 - Confirm form delivery without claiming server acceptance.
 * STEP-07 - Handle errors and close Chromium.
 */

// STEP-01: Read the target URL from .env and create the SDK client.
const websiteURL = process.env.FRIENDLY_CAPTCHA_V2_TARGET_URL;
if (!websiteURL) throw new Error('Set FRIENDLY_CAPTCHA_V2_TARGET_URL in .env.');
const solverTimeout = 300_000;
const client = new CaptchaClient({
  clientKey: process.env.CAPTCHA_API_KEY || 'YOUR_API_KEY',
  timeout: solverTimeout
});

let browser;
let page;

// STEP-02: Launch Chromium and install SDK blocking before navigation.
chromium
  .launch({ headless: process.env.HEADLESS === 'true' })
  .then((instance) => {
    browser = instance;
    return browser.newPage({ serviceWorkers: 'block' });
  })
  .then((openedPage) => {
    page = openedPage;
    return page.route('**/*', (route) => {
      if (new URL(route.request().url()).pathname.includes('/@friendlycaptcha/sdk')) {
        return route.abort();
      }
      // Preserve other routes, including a caller's existing network handlers.
      return route.fallback();
    });
  })
  .then(() => page.goto(websiteURL, { waitUntil: 'domcontentloaded' }))
  // STEP-03: The demo mount is hidden; wait for its presence rather than visibility.
  .then(() => page.locator('#frcMount').waitFor({ state: 'attached' }))
  .then(() =>
    page.evaluate(() => {
      const mount = document.querySelector('#frcMount');
      const config = [...document.scripts].find(
        (script) =>
          script.textContent.includes('new FriendlyCaptchaSDK') &&
          script.textContent.includes('createWidget')
      );
      if (!config) throw new Error('The demo v2 configuration could not be extracted.');
      if (!mount?.closest('form')) throw new Error('The Friendly Captcha demo form is missing.');
      if (window.frcWidget) throw new Error('The Friendly Captcha widget SDK was not blocked.');
      const websiteKey = config.textContent.match(/\bsitekey\s*:\s*["'](?<key>[^"']+)["']/)?.groups
        ?.key;
      if (!websiteKey) throw new Error('The demo v2 configuration could not be extracted.');
      return { websiteURL: location.href, websiteKey };
    })
  )
  .then((parameters) => {
    // STEP-04: The SDK creates and polls the task; the page key is not hardcoded.
    const task = new Tasks.FriendlyCaptchaTaskProxyless({ ...parameters, version: 'v2' });
    return client.solve(task);
  })
  .then((solution) => {
    // STEP-05: Log the complete solution and deliver its token to the configured v2 field.
    console.log('Solution:', solution);
    if (typeof solution.token !== 'string' || !solution.token) {
      throw new Error('Captcha Solver returned an empty Friendly Captcha token.');
    }
    return page.evaluate((token) => {
      const mount = document.querySelector('#frcMount');
      const form = mount?.closest('form');
      if (!form) throw new Error('The Friendly Captcha demo form is missing.');
      if (window.frcWidget) throw new Error('The Friendly Captcha widget SDK was not blocked.');
      const name = mount.getAttribute('data-form-field-name') || 'frc-captcha-response';
      let field = [...form.querySelectorAll('input, textarea')].find(
        (input) => input.name === name
      );
      if (!field) {
        // Blocking the SDK also prevents it from creating the usual hidden v2 input.
        field = document.createElement('input');
        field.type = 'hidden';
        field.name = name;
        form.appendChild(field);
      }
      field.value = token;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));

      // STEP-06: The demo cancels submission and has no server-side token verification.
      // Its simulated success UI does not prove that the supplied token is valid.
      // This checks form delivery only. A real integration must check its backend's
      // siteverify result using the website owner's Friendly Captcha API key.
      const values = new FormData(form).getAll(name);
      return values.length === 1 && values.at(0) === token;
    }, solution.token);
  })
  .then((delivered) => {
    if (!delivered) throw new Error('The Friendly Captcha v2 token is missing from the form data.');
    console.log(
      'Page confirmation: Friendly Captcha v2 token delivered to the form; server acceptance is not checked'
    );
  })
  // STEP-07: Report errors and always close Chromium, matching the other examples.
  .catch(console.error)
  .finally(() => browser?.close());
