import { readFileSync } from 'node:fs';

import { CaptchaClient, Tasks } from '@captcha-solver-api/javascript-sdk';

/**
 * Solve a Yandex SmartCaptcha Kaleidoscope puzzle from a captured image and its matching steps.
 * It uses Tasks.YandexSmartCaptchaKaleidoscopeTask and CaptchaClient.solve(), returning the
 * number of slider-arrow clicks as a string. Applying the clicks is specific to the source page.
 *
 * How it works:
 * STEP-01 - Create the SDK client.
 * STEP-02 - Read the captured image and matching rotation steps.
 * STEP-03 - Send the task and wait for the solver result.
 * STEP-04 - Print the required click count or report an error.
 */

// STEP-01: Create the SDK client with the API key from CAPTCHA_API_KEY.
const client = new CaptchaClient({
  clientKey: process.env.CAPTCHA_API_KEY || 'YOUR_API_KEY'
});

// STEP-02: Keep the image and steps from the same captured challenge together.
// The SDK reference image is 592x356; the API guide lists a 320x180 source image.
// Use a fresh original capture with its matching steps for live solving; do not resize it.
const image =
  process.env.YANDEX_KALEIDOSCOPE_IMAGE ||
  new URL('../assets/yandex-smartcaptcha-kaleidoscope.jpg', import.meta.url);
const steps =
  process.env.YANDEX_KALEIDOSCOPE_STEPS ||
  '[7,15,14,0,11,6,6,0,11,15,6,10,1,14,3,12,9,0,15,1,5,1,8,11,12,11,0,12,1,10,1,4,14,6,10,6,10,8,3,0,5,9,7,8,0,3,8,0,9,12,12,11,3,0,8,10]';
const task = new Tasks.YandexSmartCaptchaKaleidoscopeTask({
  image: readFileSync(image).toString('base64'),
  task: steps
});

client
  // STEP-03: The SDK creates the task and polls its result.
  .solve(task)
  .then((clicks) => {
    // STEP-04: Print the click count returned by the SDK.
    console.log(clicks);
    // Apply this many slider-arrow clicks to the original challenge and verify it there.
  })
  // STEP-04: Report errors raised while solving the CAPTCHA.
  .catch(console.error);
