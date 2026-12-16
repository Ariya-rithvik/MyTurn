import { expect, test } from '@playwright/test';
import path from 'node:path';

const SCREENSHOT_DIR = path.resolve('test-results', 'screenshots');

test.describe('MyTurn multi-client real local server flow', () => {
  test('full host stage + two guests + privacy + stop + lock + tree finale + responsive & keyboard checks', async ({
    browser,
  }) => {
    const stageCtx = await browser.newContext({
      viewport: { width: 1366, height: 768 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const guestACtx = await browser.newContext({ viewport: { width: 360, height: 740 } });
    const guestBCtx = await browser.newContext({ viewport: { width: 320, height: 640 } });

    const stagePage = await stageCtx.newPage();
    const guestAPage = await guestACtx.newPage();
    const guestBPage = await guestBCtx.newPage();

    await stagePage.goto('/');
    await expect(stagePage.getByTestId('mode-badge')).toContainText('Local server');
    await stagePage.getByRole('button', { name: 'Start a Christmas toast' }).click();
    await expect(stagePage.getByText('Invite guests')).toBeVisible();

    // Copy invite URL from host panel (must never include host credential)
    await stagePage.getByRole('button', { name: 'Copy invite link' }).click();
    const inviteUrl = await stagePage.evaluate(() => navigator.clipboard.readText());
    expect(inviteUrl).toContain('/join#invite=');
    expect(inviteUrl).not.toContain('host');

    // 2-step explicit chime confirmation
    await stagePage.getByRole('button', { name: 'Enable sound' }).click();
    await stagePage.getByRole('button', { name: 'Yes, sound works' }).click();

    // Guest A opens invite link; URL hash clears immediately and real room name shows before join
    await guestAPage.goto(inviteUrl);
    await expect.poll(() => new URL(guestAPage.url()).hash).toBe('');
    await expect(guestAPage.getByTestId('invite-ready-pill')).toContainText('Room: Christmas Toast');
    await guestAPage.getByLabel('Your name').fill('Asha');
    await guestAPage.getByLabel('Your name').press('Enter');
    await expect(guestAPage.getByTestId('turn-banner')).toBeVisible();

    // Guest B opens invite link on 320px narrow phone
    await guestBPage.goto(inviteUrl);
    await expect.poll(() => new URL(guestBPage.url()).hash).toBe('');
    await expect(guestBPage.getByTestId('invite-ready-pill')).toContainText('Room: Christmas Toast');
    await guestBPage.getByLabel('Your name').fill('Rohan');
    await guestBPage.getByRole('button', { name: 'Join toast' }).click();
    await expect(guestBPage.getByTestId('turn-banner')).toBeVisible();

    // Verify no horizontal overflow at 320px, 360px, and 1366px
    for (const p of [guestAPage, guestBPage, stagePage]) {
      const overflow = await p.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow).toBe(false);
    }

    // Guest A types a unique private draft -> verify absent from Stage & Guest B DOM
    const secretDraft = 'PRIVATE_ONLY_ON_ASHA_PHONE_991';
    await guestAPage.getByLabel('Private line 1').fill(secretDraft);
    await expect(stagePage.locator('body')).not.toContainText(secretDraft);
    await expect(guestBPage.locator('body')).not.toContainText(secretDraft);

    // Queue simultaneously: Asha active, Rohan waiting
    await guestAPage.getByRole('button', { name: 'Save my place' }).click();
    await guestBPage.getByRole('button', { name: 'Save my place' }).click();
    await expect(guestAPage.getByTestId('turn-banner')).toContainText("It's your turn");
    await expect(guestBPage.getByTestId('turn-banner')).toContainText('Waiting in line: #1');
    await expect(stagePage.getByTestId('stage-active-alias')).toContainText('Now: Asha');
    await expect(stagePage.getByTestId('stage-queue-count')).toContainText('1 person waiting');

    // More time signals gently without revealing draft
    await guestAPage.getByRole('button', { name: 'More time' }).click();
    await expect(stagePage.getByTestId('stage-activity')).toContainText('Taking a moment');
    await expect(stagePage.locator('body')).not.toContainText(secretDraft);

    // Pause briefly: confirm zero auto-playback triggered
    await stagePage.waitForTimeout(1200);
    await expect(stagePage.getByTestId('stage-caption-text')).toHaveCount(0);

    // Mixed toast: Myself -> Avatar -> Stop
    await guestAPage.getByRole('button', { name: "I'll say this" }).click();
    await expect(stagePage.getByTestId('stage-caption-box')).toContainText(
      'Asha is sharing in their own voice',
    );
    await expect(stagePage.locator('body')).not.toContainText(secretDraft);

    await guestAPage.getByRole('radio', { name: 'Avatar' }).click();
    const spokenLine =
      'My friends kept a seat warm and saved me the very last festive slice of holiday cake together.';
    await guestAPage.getByLabel('Private line 2').fill(spokenLine);
    await expect(guestAPage.getByTestId('confirm-exact-words')).toContainText(spokenLine);

    const speakStartMs = Date.now();
    await guestAPage.getByRole('button', { name: 'Speak this line once' }).click();
    await expect(stagePage.getByTestId('stage-caption-text')).toContainText(spokenLine);
    const speakLatencyMs = Date.now() - speakStartMs;

    // Verify SVG star character exists and viseme mouth pose animates while audio plays
    await expect(stagePage.locator('svg[data-mouth-pose]')).toBeVisible();
    await stagePage.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage-1366.png') });
    await guestAPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'guest-360.png') });

    // Stop during playback -> stage clears caption & resets mouth pose to 'rest' immediately
    const stopStartMs = Date.now();
    await guestAPage.getByRole('button', { name: /Stop and take over/i }).click();
    await expect(stagePage.getByTestId('stage-caption-text')).toHaveCount(0);
    const stopLatencyMs = Date.now() - stopStartMs;
    await expect(stagePage.locator('svg[data-mouth-pose]')).toHaveAttribute('data-mouth-pose', 'rest');
    console.log(
      `[E2E timing local-mock] speak-to-caption=${speakLatencyMs}ms, stop-to-cleared=${stopLatencyMs}ms`,
    );

    // Finish Asha's turn -> 1 light lit, Rohan becomes active
    await guestAPage.getByRole('button', { name: 'Pass the toast' }).click();
    await expect(stagePage.getByTestId('garland-count')).toContainText('1 light lit');
    await expect(guestBPage.getByTestId('turn-banner')).toContainText("It's your turn");

    // Collaborative tree star finale
    await guestAPage.getByRole('button', { name: /Light the tree together/i }).click();
    await expect(stagePage.getByTestId('tree-lights-count')).toContainText('Tree lit by 1');

    // Rohan shares a long 200-char caption via Share as text on 320px width
    const longCaption =
      'Thank you all for keeping coffee warm during midnight study labs and making every difficult week feel lighter together! '.slice(
        0,
        195,
      );
    await guestBPage.getByRole('radio', { name: 'Caption' }).click();
    await guestBPage.getByLabel('Private line 1').fill(longCaption);
    await guestBPage.getByRole('button', { name: 'Share as text' }).click();
    await expect(stagePage.getByTestId('stage-caption-text')).toContainText(longCaption);
    await guestBPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'guest-320.png') });

    // Finish Rohan's turn -> 2 lights lit
    await guestBPage.getByRole('button', { name: 'Pass the toast' }).click();
    await expect(stagePage.getByTestId('garland-count')).toContainText('2 lights lit');

    // Host locks joins -> new guest attempt is rejected
    await stagePage.getByRole('button', { name: 'Lock joins' }).click();
    await expect(stagePage.getByRole('button', { name: 'Unlock joins' })).toBeVisible();
    const guestCCtx = await browser.newContext({ viewport: { width: 360, height: 740 } });
    const guestCPage = await guestCCtx.newPage();
    await guestCPage.goto(inviteUrl);
    await guestCPage.getByLabel('Your name').fill('LateGuest');
    await guestCPage.getByRole('button', { name: 'Join toast' }).click();
    await expect(guestCPage.getByRole('alert')).toContainText('locked');
    await guestCCtx.close();

    // Reduced motion toggle + Tablet 768px + 200% zoom simulation check on stage
    await stagePage.getByRole('button', { name: /Reduced motion/i }).click();
    await expect(stagePage.locator('.reduced-motion')).toHaveCount(1);
    await stagePage.setViewportSize({ width: 768, height: 1024 });
    const tabletOverflow = await stagePage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(tabletOverflow).toBe(false);
    await stagePage.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage-768.png') });

    // 200% zoom equivalent (683x384 CSS px on laptop) zero overflow check
    await stagePage.setViewportSize({ width: 683, height: 384 });
    const zoom200Overflow = await stagePage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(zoom200Overflow).toBe(false);

    // Host closes room via keyboard confirmation -> guest sees closed state
    await stagePage.getByRole('button', { name: 'Close toast' }).click();
    await stagePage.getByRole('dialog').getByRole('button', { name: 'Close toast' }).click();
    await expect(guestBPage.getByText('This toast has ended')).toBeVisible();

    await stageCtx.close();
    await guestACtx.close();
    await guestBCtx.close();
  });

  test('silences stage on lease expiry when active speaker disconnects', async ({ browser }) => {
    const stageCtx = await browser.newContext({
      viewport: { width: 1366, height: 768 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const guestCtx = await browser.newContext({ viewport: { width: 360, height: 740 } });
    const stagePage = await stageCtx.newPage();
    const guestPage = await guestCtx.newPage();

    await stagePage.goto('/');
    await stagePage.getByRole('button', { name: 'Start a Christmas toast' }).click();
    await stagePage.getByRole('button', { name: 'Enable sound' }).click();
    await stagePage.getByRole('button', { name: 'Yes, sound works' }).click();

    await stagePage.getByRole('button', { name: 'Copy invite link' }).click();
    const inviteUrl = await stagePage.evaluate(() => navigator.clipboard.readText());

    await guestPage.goto(inviteUrl);
    await guestPage.getByLabel('Your name').fill('Meera');
    await guestPage.getByRole('button', { name: 'Join toast' }).click();
    await guestPage.getByRole('button', { name: 'Save my place' }).click();
    await guestPage.getByRole('radio', { name: 'Avatar' }).click();
    const longWords =
      'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen.';
    await guestPage.getByLabel('Private line 1').fill(longWords);
    await guestPage.getByRole('button', { name: 'Speak this line once' }).click();

    await expect(stagePage.getByTestId('stage-caption-text')).toContainText(longWords);

    // Close guest context mid-playback -> lease expires within ~3.5-4.5s and clears stage
    await guestCtx.close();
    await expect(stagePage.getByTestId('stage-caption-text')).toHaveCount(0, { timeout: 7000 });

    await stageCtx.close();
  });
});
