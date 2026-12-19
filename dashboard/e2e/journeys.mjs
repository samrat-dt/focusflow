import { launch } from './cdp.mjs';

export async function journeys({ BASE, TOKEN, shots }) {
  const b = await launch(),
    results = [];
  async function step(label, expr) {
    await b.until(expr);
    results.push('PASS ' + label);
  }
  try {
    await b.goto(BASE + '/#token=' + TOKEN);
    await step(
      'composer and token cleanup',
      "document.querySelector('#request') && !location.hash.includes('token=')",
    );
    await b.evaluate("document.querySelector('[data-act=settings]').click()");
    await step('native preferences', "document.querySelector('[data-setting=terminal_app]')");
    for (const i of [1, 2, 3, 4, 5, 6, 7]) {
      await b.evaluate('document.querySelector(\'[data-pref=tab][data-arg=\\"' + i + '\\"]\').click()');
      await step(
        'preferences ' + i,
        "document.querySelector('#prefContent .preference') || document.querySelector('#remember')",
      );
    }
    await b.evaluate("document.querySelector('dialog').close();location.hash='tasks'");
    await step('task timeline', "document.querySelector('#filter')");
    await b.goto(BASE + '/?quick#token=' + TOKEN);
    await step('compact composer', "document.querySelector('.spot-entry')");
    if (shots) await b.shot(shots + '/e2e-last.png');
    return { results, errors: [...new Set(b.errors)] };
  } finally {
    b.close();
  }
}
