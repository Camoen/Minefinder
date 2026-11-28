const { test, expect } = require('@playwright/test');

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

async function loadGame(page) {
  await page.goto('/');
  await expect(page.locator('canvas')).toBeAttached();
  await expect(page.getByRole('button', { name: 'Individual' })).toBeVisible();
  expect(await page.evaluate(() => Vue.version)).toMatch(/^3\./);
  expect(await page.evaluate(() => typeof Vuetify.createVuetify)).toBe('function');
}

test('single-player canvas renders, reveals cells, flags and resets without errors', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  await page.getByRole('button', { name: 'Individual' }).click();
  const canvas = page.locator('canvas');
  await expect(canvas).toBeVisible();
  await canvas.click({ position: { x: 25, y: 125 } });
  await expect.poll(() => page.evaluate(() => minefield.minesPlaced)).toBe(true);
  await expect.poll(() => page.evaluate(() => [...minefield.board.values()].filter(cell => cell.revealed).length)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => minefield.minePositions.mines.length)).toBe(10);

  const emptyCell = await page.evaluate(() => [...minefield.board.values()].find(cell => !cell.revealed && cell.value !== 'M')?.cellKey);
  expect(emptyCell).toBeTruthy();
  const [x, y] = emptyCell.split('|').map(Number);
  await canvas.click({ position: { x: 25 + x * 40, y: 125 + y * 40 }, button: 'right' });
  await expect.poll(() => page.evaluate(key => minefield.board.get(key).flagged, emptyCell)).toBe(true);
  await expect.poll(() => page.evaluate(() => minefield.flaggedCells)).toBe(1);

  await canvas.click({ position: { x: 180, y: 65 } });
  await expect.poll(() => page.evaluate(() => minefield.minesPlaced)).toBe(false);
  await expect.poll(() => page.evaluate(() => minefield.flaggedCells)).toBe(0);
  await expect.poll(() => page.evaluate(() => minefield.board.size)).toBe(81);
  expect(errors).toEqual([]);
});

test('changing difficulty resizes the board and highlights only the selected mode', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  await page.getByRole('button', { name: 'Individual' }).click();
  const canvas = page.locator('canvas');
  const modes = [
    { x: 180, name: 'intermediate', cells: 256, mines: 40 },
    { x: 530, name: 'expert', cells: 480, mines: 99 },
    { x: 50, name: 'beginner', cells: 81, mines: 10 }
  ];
  for (const mode of modes) {
    await canvas.click({ position: { x: mode.x, y: 15 } });
    await expect.poll(() => page.evaluate(() => minefield.board.size)).toBe(mode.cells);
    const state = await page.evaluate(() => ({
      mode: minefield.mode,
      mines: minefield.header.mineTracker.displayText.text,
      selected: [minefield.header.beginnerButton, minefield.header.intermediateButton, minefield.header.expertButton]
        .map(button => button.selected)
    }));
    expect(state.mode).toBe(mode.name);
    expect(Number(state.mines)).toBe(mode.mines);
    expect(state.selected.filter(Boolean)).toHaveLength(1);
  }
  expect(errors).toEqual([]);
});

test('repeated flagging does not accumulate hover listeners', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  await page.getByRole('button', { name: 'Individual' }).click();
  await page.locator('canvas').click({ position: { x: 25, y: 125 } });
  const key = await page.evaluate(() => [...minefield.board.values()].find(cell => !cell.revealed)?.cellKey);
  expect(key).toBeTruthy();
  const [x, y] = key.split('|').map(Number);
  const canvas = page.locator('canvas');
  for (let i = 0; i < 6; i++) {
    await canvas.click({ position: { x: 25 + 40 * x, y: 125 + 40 * y }, button: 'right' });
  }
  const state = await page.evaluate(cellKey => {
    const cell = minefield.board.get(cellKey);
    return {
      flagged: cell.flagged,
      remaining: minefield.flaggedCells,
      enterListeners: cell.square.listenerCount('mouseenter'),
      leaveListeners: cell.square.listenerCount('mouseleave')
    };
  }, key);
  expect(state).toEqual({ flagged: false, remaining: 0, enterListeners: 1, leaveListeners: 1 });
  expect(errors).toEqual([]);
});

test('expert blank cascade stays responsive, reveals each safe cell once, and preserves flag colors', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  const result = await page.evaluate(() => {
    minefield.createNewGame('expert');
    const cells = [...minefield.board.values()];
    for (const cell of cells.slice(-99)) cell.value = 'M';
    minefield.minesPlaced = true;
    const first = minefield.board.get('0|0');
    const start = performance.now();
    minefield.revealCells(first);
    const duration = performance.now() - start;
    const afterCascade = cells.filter(cell => cell.revealed).length;
    const flag = cells.find(cell => cell.value === 'M');
    minefield.flagCell(flag.xCoord + minefield.boardContainer.x + 1,
      flag.yCoord + minefield.boardContainer.y + 1);
    const flaggedColor = flag.square.tint;
    for (const cell of cells) {
      if (cell.value === 'E') minefield.revealCells(cell);
    }
    return {
      duration, afterCascade, remaining: minefield.cellsRemaining,
      revealed: cells.filter(cell => cell.revealed && cell.value !== 'M').length,
      gameOver: minefield.gameOver, gameWon: minefield.gameWon,
      result: minefield.result, flaggedColor
    };
  });
  expect(result.afterCascade).toBeGreaterThan(300);
  expect(result.duration).toBeLessThan(1000);
  expect(result.remaining).toBe(0);
  expect(result.revealed).toBe(381);
  expect(result.gameOver).toBe(true);
  expect(result.gameWon).toBe(true);
  expect(result.result.safeCellsRevealed).toBe(381);
  expect(result.flaggedColor).toBe(0xFFFF00);
  expect(errors).toEqual([]);
});

test('blank reveal respects flags and mine-adjacent numbers on a fixed board', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  const state = await page.evaluate(() => {
    minefield.createNewGame('beginner');
    const mines = ['0|0', '2|0', '0|2', '2|2', '6|0', '7|0', '8|0', '6|1', '7|1', '8|1'];
    for (const key of mines) minefield.board.get(key).value = 'M';
    minefield.minesPlaced = true;
    const flagged = minefield.board.get('4|4');
    minefield.flagCell(flagged.xCoord + minefield.boardContainer.x + 1,
      flagged.yCoord + minefield.boardContainer.y + 1);
    minefield.revealCells(minefield.board.get('1|1'));
    const center = minefield.board.get('1|1');
    const boundary = minefield.board.get('3|3');
    const blank = minefield.board.get('5|5');
    minefield.revealCells(blank);
    for (const cell of minefield.board.values()) {
      if (cell.value === 'E' && !cell.flagged) minefield.revealCells(cell);
    }
    return {
      center: center.value, centerText: center.cellText.text,
      boundary: boundary.value, blank: blank.value,
      flagged: flagged.flagged, flaggedRevealed: flagged.revealed,
      remaining: minefield.cellsRemaining,
      revealed: [...minefield.board.values()].filter(cell => cell.revealed).length
    };
  });
  expect(state.center).toBe('4');
  expect(state.centerText).toBe('4');
  expect(state.boundary).toBe('1');
  expect(state.blank).toBe('B');
  expect(state.flagged).toBe(true);
  expect(state.flaggedRevealed).toBe(false);
  expect(state.revealed).toBe(70);
  expect(state.remaining).toBe(1);
  expect(errors).toEqual([]);
});

test('mine sampling produces unique mines and keeps the first expert click safe', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  const samples = await page.evaluate(() => {
    minefield.createNewGame('expert');
    const x = minefield.boardContainer.x + 1;
    const y = minefield.boardContainer.y + 1;
    const results = [];
    for (let attempt = 0; attempt < 25; attempt++) {
      for (const cell of minefield.board.values()) cell.value = 'E';
      minefield.createMines(x, y);
      const { safe, mines } = minefield.minePositions;
      results.push({ safe, count: mines.length, unique: new Set(mines).size,
        safeIsMine: mines.includes(safe), actual: [...minefield.board.values()].filter(cell => cell.value === 'M').length });
    }
    return results;
  });
  for (const sample of samples) {
    expect(sample).toEqual({ safe: '0|0', count: 99, unique: 99, safeIsMine: false, actual: 99 });
  }
  expect(errors).toEqual([]);
});

async function login(page, username) {
  await loadGame(page);
  await page.getByRole('button', { name: 'Multiplayer' }).click();
  await page.getByRole('textbox', { name: 'Username' }).fill(username);
  await page.getByRole('button', { name: 'Select Username' }).click();
  await expect(page.getByText(`Hello, ${username}!`)).toBeVisible();
}

test('duplicate usernames and room names do not enter an unauthorized game', async ({ browser }) => {
  const first = await browser.newPage();
  const second = await browser.newPage();
  const errors = watchErrors(second);
  try {
    await login(first, 'taken-name');
    await loadGame(second);
    await second.getByRole('button', { name: 'Multiplayer' }).click();
    await second.getByRole('textbox', { name: 'Username' }).fill('taken-name');
    await second.getByRole('button', { name: 'Select Username' }).click();
    await expect(second.locator('p[role="alert"]')).toContainText('unique username');
    await expect(second.getByRole('textbox', { name: 'Username' })).toBeVisible();
    await second.getByRole('textbox', { name: 'Username' }).fill('new-name');
    await second.getByRole('button', { name: 'Select Username' }).click();
    await expect(second.getByText('Hello, new-name!')).toBeVisible();

    await first.getByRole('textbox', { name: 'Room Name' }).fill('taken-room');
    await first.getByRole('button', { name: 'Create Room' }).click();
    await expect(first.locator('canvas')).toBeVisible();
    await expect(second.getByRole('button', { name: 'taken-room' })).toBeVisible();
    await second.getByRole('textbox', { name: 'Room Name' }).fill('taken-room');
    await expect(second.getByRole('button', { name: 'Create Room' })).toBeDisabled();
    await second.getByRole('textbox', { name: 'Room Name' }).fill('available-room');
    await second.getByRole('button', { name: 'Create Room' }).click();
    await expect(second.locator('#roomScoreboard')).toContainText('new-name (you)');
    expect(errors).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

test('two browsers join a room, synchronize a game and reset', async ({ browser }) => {
  const leader = await browser.newPage();
  const guest = await browser.newPage();
  const leaderErrors = watchErrors(leader);
  const guestErrors = watchErrors(guest);
  try {
    await login(leader, 'leader-browser');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('browser-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await expect(leader.locator('canvas')).toBeVisible();
    await login(guest, 'guest-browser');
    await guest.getByRole('button', { name: 'browser-room' }).click();
    await expect(guest.locator('canvas')).toBeVisible();
    await expect.poll(() => leader.evaluate(() => minefield.header.expertButton.visible)).toBe(true);
    await expect.poll(() => guest.evaluate(() => minefield.header.expertButton.visible)).toBe(false);
    expect(await guest.evaluate(() => minefield.header.newGameButton.visible)).toBe(false);
    await expect(guest.locator('.board-tip')).toHaveCount(0);
    await expect(leader.locator('.board-tip')).toContainText('Choose a difficulty');

    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => guest.evaluate(() => minefield.minesPlaced)).toBe(true);
    await expect.poll(() => guest.evaluate(() => [...minefield.board.values()].filter(cell => cell.revealed).length)).toBeGreaterThan(0);
    await expect(guest.locator('#roomScoreboard')).toBeVisible();
    await expect(guest.locator('#roomScoreboard')).toContainText('leader-browser');
    await expect.poll(() => guest.evaluate(() => vueApp.playerStatuses['leader-browser']?.mines)).toBe(10);

    await leader.locator('canvas').click({ position: { x: 180, y: 65 } });
    await expect.poll(() => guest.evaluate(() => minefield.minesPlaced)).toBe(false);
    expect(await guest.evaluate(() => minefield.header.beginnerButton.visible)).toBe(false);
    expect(leaderErrors).toEqual([]);
    expect(guestErrors).toEqual([]);
  } finally {
    await leader.close();
    await guest.close();
  }
});

test('promoted guest gains visible difficulty and new game controls', async ({ browser }) => {
  const leader = await browser.newPage();
  const guest = await browser.newPage();
  const errors = [watchErrors(leader), watchErrors(guest)];
  try {
    await login(leader, 'promoted-leader');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('promotion-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await login(guest, 'promoted-guest');
    await guest.getByRole('button', { name: 'promotion-room' }).click();
    await expect.poll(() => guest.evaluate(() => minefield.header.newGameButton.visible)).toBe(false);
    await expect(guest.locator('.board-tip')).toHaveCount(0);
    await leader.getByRole('button', { name: 'Leave Room' }).click();
    await expect.poll(() => guest.evaluate(() => vueApp.userIsLeader)).toBe(true);
    expect(await guest.evaluate(() => minefield.header.newGameButton.visible)).toBe(true);
    expect(await guest.evaluate(() => minefield.header.expertButton.visible)).toBe(true);
    await expect(guest.locator('.board-tip')).toContainText('Choose a difficulty');
    expect(errors).toEqual([[], []]);
  } finally {
    await leader.close();
    await guest.close();
  }
});

test('promoted spectator receives a fresh round when the only active player leaves', async ({ browser }) => {
  const leader = await browser.newPage();
  const spectator = await browser.newPage();
  const errors = [watchErrors(leader), watchErrors(spectator)];
  try {
    await login(leader, 'orphan-browser-leader');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('orphan-browser-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => leader.evaluate(() => minefield.minesPlaced)).toBe(true);
    await login(spectator, 'orphan-browser-spectator');
    await spectator.getByRole('button', { name: 'orphan-browser-room' }).click();
    await expect(spectator.locator('p[role="status"]')).toContainText('round is in progress');
    await expect(spectator.locator('#roomScoreboard')).toContainText('Waiting for next round');
    await leader.getByRole('button', { name: 'Leave Room' }).click();
    await expect.poll(() => spectator.evaluate(() => vueApp.userIsLeader)).toBe(true);
    await expect(spectator.locator('p[role="status"]')).toHaveCount(0);
    await expect(spectator.locator('#roomScoreboard')).not.toContainText('Waiting for next round');
    await expect.poll(() => spectator.evaluate(() => minefield.minesPlaced)).toBe(false);
    await spectator.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => spectator.evaluate(() => minefield.minesPlaced)).toBe(true);
    expect(errors).toEqual([[], []]);
  } finally {
    await leader.close();
    await spectator.close();
  }
});

test('late joiner waits for the next round, then plays after reset', async ({ browser }) => {
  const leader = await browser.newPage();
  const late = await browser.newPage();
  const leaderErrors = watchErrors(leader);
  const lateErrors = watchErrors(late);
  try {
    await login(leader, 'early-player');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('late-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await expect(leader.locator('canvas')).toBeVisible();
    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => leader.evaluate(() => minefield.minesPlaced)).toBe(true);

    await login(late, 'late-player');
    await late.getByRole('button', { name: 'late-room' }).click();
    await expect(late.locator('p[role="status"]')).toContainText('Wait for the leader');
    await expect(late.locator('#roomScoreboard')).toContainText(/waiting for next round/i);
    await expect.poll(() => late.evaluate(() => vueApp.gameStarted)).toBe(false);

    await leader.locator('canvas').click({ position: { x: 180, y: 65 } });
    await expect.poll(() => late.evaluate(() => vueApp.playerStatuses['late-player (you)']?.spectator)).toBe(false);
    await expect(late.locator('p[role="status"]')).toHaveCount(0);
    await expect.poll(() => late.evaluate(() => minefield.minesPlaced)).toBe(false);
    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => late.evaluate(() => minefield.minesPlaced)).toBe(true);
    await expect(late.locator('p[role="status"]')).toHaveCount(0);
    expect(await late.evaluate(() => minefield.header.newGameButton.visible)).toBe(false);
    expect(leaderErrors).toEqual([]);
    expect(lateErrors).toEqual([]);
  } finally {
    await leader.close();
    await late.close();
  }
});

test('late joiner sees finished-round status after the last player loses', async ({ browser }) => {
  const leader = await browser.newPage();
  const late = await browser.newPage();
  const errors = [watchErrors(leader), watchErrors(late)];
  try {
    await login(leader, 'finished-leader');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('finished-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    const mine = await leader.evaluate(() => {
      const cell = [...minefield.board.values()].find(entry => entry.value === 'M');
      return { x: cell.xCoord + 25, y: cell.yCoord + 125 };
    });
    await leader.locator('canvas').click({ position: mine });
    await expect.poll(() => leader.evaluate(() => vueApp.playerStatuses['finished-leader (you)']?.gameOver)).toBe(true);
    await login(late, 'finished-spectator');
    await late.getByRole('button', { name: 'finished-room' }).click();
    await expect(late.locator('p[role="status"]')).toContainText('round has finished');
    await expect(late.locator('p[role="status"]')).not.toContainText('in progress');
    await leader.locator('canvas').click({ position: { x: 180, y: 65 } });
    await expect(late.locator('p[role="status"]')).toHaveCount(0);
    expect(errors).toEqual([[], []]);
  } finally {
    await leader.close();
    await late.close();
  }
});

test('joining between difficulty selection and first click uses the room mode', async ({ browser }) => {
  const leader = await browser.newPage();
  const guest = await browser.newPage();
  const leaderErrors = watchErrors(leader);
  const guestErrors = watchErrors(guest);
  try {
    await login(leader, 'mode-leader');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('mode-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await expect(leader.locator('canvas')).toBeVisible();
    await leader.locator('canvas').click({ position: { x: 180, y: 15 } });
    await expect.poll(() => leader.evaluate(() => minefield.board.size)).toBe(256);

    await login(guest, 'mode-guest');
    await guest.getByRole('button', { name: 'mode-room' }).click();
    await expect.poll(() => guest.evaluate(() => minefield.board.size)).toBe(256);
    await expect.poll(() => guest.evaluate(() => minefield.mode)).toBe('intermediate');

    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => guest.evaluate(() => minefield.minesPlaced)).toBe(true);
    await expect.poll(() => guest.evaluate(() => [...minefield.board.values()].filter(cell => cell.value === 'M').length)).toBe(40);
    expect(leaderErrors).toEqual([]);
    expect(guestErrors).toEqual([]);
  } finally {
    await leader.close();
    await guest.close();
  }
});

test('scoreboard distinguishes board outcome from best score', async ({ browser }) => {
  const leader = await browser.newPage();
  const guest = await browser.newPage();
  const leaderErrors = watchErrors(leader);
  const guestErrors = watchErrors(guest);
  try {
    await login(leader, 'score-leader');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('score-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await login(guest, 'score-guest');
    await guest.getByRole('button', { name: 'score-room' }).click();
    await expect(guest.locator('#roomScoreboard')).toContainText('score-leader');
    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => guest.evaluate(() => minefield.minesPlaced)).toBe(true);

    // Send terminal results through the normal client socket to exercise the scoreboard.
    await leader.evaluate(() => socket.emit('game-finished', 'score-leader', 'score-room', true, 3, '10', { correctFlags: 7, safeCellsRevealed: 71 }));
    await guest.evaluate(() => socket.emit('game-finished', 'score-guest', 'score-room', false, 2, '12', { correctFlags: 8, safeCellsRevealed: 60 }));
    await expect.poll(() => guest.evaluate(() => vueApp.playerStatuses['score-guest (you)']?.overallWinner)).toBe(false);
    const statuses = await guest.evaluate(() => vueApp.playerStatuses);
    expect(statuses['score-leader'].gameWon).toBe('WON');
    expect(statuses['score-guest (you)'].gameWon).toBe('LOST');
    expect(statuses['score-leader'].overallWinner).toBe(true);
    await expect(guest.locator('#roomScoreboard')).toContainText('Best score');
    await expect(guest.locator('#roomScoreboard')).not.toContainText('undefined');
    expect(leaderErrors).toEqual([]);
    expect(guestErrors).toEqual([]);
  } finally {
    await leader.close();
    await guest.close();
  }
});

test('two real board losses award best score to more correct flags', async ({ browser }) => {
  const leader = await browser.newPage();
  const guest = await browser.newPage();
  const errors = [watchErrors(leader), watchErrors(guest)];
  try {
    await login(leader, 'loss-leader');
    await leader.getByRole('textbox', { name: 'Room Name' }).fill('loss-room');
    await leader.getByRole('button', { name: 'Create Room' }).click();
    await login(guest, 'loss-guest');
    await guest.getByRole('button', { name: 'loss-room' }).click();
    await leader.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => guest.evaluate(() => minefield.minesPlaced)).toBe(true);
    const mines = await guest.evaluate(() => [...minefield.board.values()].filter(cell => cell.value === 'M').slice(0, 2).map(cell => ({ x: cell.xCoord + 25, y: cell.yCoord + 125 })));
    await guest.locator('canvas').click({ position: mines[0], button: 'right' });
    await guest.locator('canvas').click({ position: mines[1] });
    await expect.poll(() => guest.evaluate(() => vueApp.playerStatuses['loss-guest (you)']?.gameOver)).toBe(true);
    await leader.locator('canvas').click({ position: mines[0] });
    await expect.poll(() => guest.evaluate(() => vueApp.playerStatuses['loss-guest (you)']?.overallWinner)).toBe(true);
    const statuses = await guest.evaluate(() => vueApp.playerStatuses);
    expect(statuses['loss-leader'].gameWon).toBe('LOST');
    expect(statuses['loss-guest (you)'].gameWon).toBe('LOST');
    expect(statuses['loss-leader'].overallWinner).toBe(false);
    for (const name of ['loss-leader', 'loss-guest (you)']) {
      expect(statuses[name].correctFlags, `${name} correct flags`).toBeGreaterThanOrEqual(0);
      expect(statuses[name].safeCellsRevealed, `${name} safe cells`).toBeGreaterThanOrEqual(0);
      const row = guest.locator('.score-row').filter({ has: guest.locator('.score-name', { hasText: name }) });
      await expect(row).toContainText(/\d+ correct flags · \d+ safe cells/);
    }
    const score = guest.locator('#roomScoreboard');
    await expect(score).toContainText('1 correct flags');
    await expect(score).toContainText('safe cells');
    await expect(score).toContainText('Best score');
    await expect(score).not.toContainText('undefined');
    expect(errors).toEqual([[], []]);
  } finally {
    await leader.close();
    await guest.close();
  }
});

test('missing legacy progress displays an explanation instead of blank numbers', async ({ page }) => {
  await login(page, 'old-score-client');
  await page.getByRole('textbox', { name: 'Room Name' }).fill('old-score-room');
  await page.getByRole('button', { name: 'Create Room' }).click();
  await expect(page.locator('#roomScoreboard')).toContainText('old-score-client');
  await page.evaluate(() => {
    vueApp.players = { 'old-score-client (you)': { leader: true, gameOver: true, gameWon: false, mines: 2, time: 5 } };
  });
  const score = page.locator('#roomScoreboard');
  await expect(score).toContainText('Progress unavailable for this round');
  await expect(score).not.toContainText('undefined correct flags');
});

test('desktop multiplayer keeps the scoreboard beside the board with readable results', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1250, height: 850 });
  await login(page, 'layout-player');
  await page.getByRole('textbox', { name: 'Room Name' }).fill('layout-room');
  await page.getByRole('button', { name: 'Create Room' }).click();
  const board = page.locator('#gameContainer');
  const scoreboard = page.locator('#roomScoreboard');
  await expect(board).toBeVisible();
  await expect(scoreboard).toContainText('layout-player');
  await page.locator('canvas').click({ position: { x: 180, y: 15 } });
  await expect.poll(() => page.evaluate(() => minefield.board.size)).toBe(256);
  const boardBox = await board.boundingBox();
  const scoreBox = await scoreboard.boundingBox();
  expect(scoreBox.x).toBeGreaterThan(boardBox.x + boardBox.width);
  expect(Math.abs(scoreBox.y - boardBox.y)).toBeLessThan(30);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1250);
  const colors = await scoreboard.evaluate(el => ({
    foreground: getComputedStyle(el).color,
    background: getComputedStyle(el).backgroundColor
  }));
  expect(colors.foreground).not.toMatch(/rgba?\(255, 255, 255/);
  expect(colors.background).toBe('rgb(255, 255, 255)');
  expect(errors).toEqual([]);
});

test('mobile multiplayer stacks the scoreboard below a scrollable board', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = watchErrors(page);
  try {
    await login(page, 'mobile-player');
    await page.getByRole('textbox', { name: 'Room Name' }).fill('mobile-room');
    await page.getByRole('button', { name: 'Create Room' }).click();
    await page.locator('canvas').click({ position: { x: 180, y: 15 } });
    await expect.poll(() => page.evaluate(() => minefield.board.size)).toBe(256);
    const boardBox = await page.locator('#gameContainer').boundingBox();
    const scoreBox = await page.locator('#roomScoreboard').boundingBox();
    expect(scoreBox.y).toBeGreaterThanOrEqual(boardBox.y + boardBox.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(page.getByRole('button', { name: 'Leave Room' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('mobile layout keeps controls visible and scrolls wide boards without page overflow', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = watchErrors(page);
  try {
    await loadGame(page);
    await page.getByRole('button', { name: 'Individual' }).click();
    await expect(page.locator('canvas')).toBeVisible();
    await page.locator('canvas').click({ position: { x: 180, y: 15 } });
    await expect.poll(() => page.evaluate(() => minefield.board.size)).toBe(256);
    const dimensions = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      boardScrollWidth: document.querySelector('.board-scroll').scrollWidth,
      boardClientWidth: document.querySelector('.board-scroll').clientWidth
    }));
    expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewportWidth);
    expect(dimensions.boardScrollWidth).toBeGreaterThan(dimensions.boardClientWidth);
    await expect(page.getByRole('button', { name: 'Back to Menu' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('forms reject whitespace and names beyond the server limit', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  await page.getByRole('button', { name: 'Multiplayer' }).click();
  const username = page.getByRole('textbox', { name: 'Username' });
  const submit = page.getByRole('button', { name: 'Select Username' });
  await username.fill(' invalid ');
  await expect(submit).toBeDisabled();
  await username.fill('x'.repeat(41));
  await expect(submit).toBeDisabled();
  await username.fill('valid-player');
  await submit.click();
  await expect(page.getByText('Hello, valid-player!')).toBeVisible();
  const room = page.getByRole('textbox', { name: 'Room Name' });
  const create = page.getByRole('button', { name: 'Create Room' });
  await room.fill(' invalid ');
  await expect(create).toBeDisabled();
  await room.fill('x'.repeat(41));
  await expect(create).toBeDisabled();
  expect(errors).toEqual([]);
});

test('username and room fields show readable text, hints, and cursor on the white card', async ({ page }) => {
  const errors = watchErrors(page);
  await loadGame(page);
  await page.getByRole('button', { name: 'Multiplayer' }).click();

  async function expectReadableField(name, value) {
    const input = page.getByRole('textbox', { name });
    await expect(input).toBeVisible();
    await input.focus();
    await input.fill(value);
    await expect(input).toHaveValue(value);
    const colors = await input.evaluate(element => {
      const field = element.closest('.v-input');
      const label = field.querySelector('.v-label');
      const hint = field.querySelector('.v-messages');
      return {
        text: getComputedStyle(element).color,
        caret: getComputedStyle(element).caretColor,
        placeholder: getComputedStyle(element, '::placeholder').color,
        label: getComputedStyle(label).color,
        hint: getComputedStyle(hint).color,
        background: getComputedStyle(document.querySelector('#roomSelection')).backgroundColor
      };
    });
    // This card is white; white-on-white text or a white caret is invisible.
    expect(colors.background).toBe('rgb(255, 255, 255)');
    for (const color of ['text', 'caret', 'placeholder', 'label', 'hint']) {
      expect(colors[color], `${name} ${color}`).not.toMatch(/rgba?\(255, 255, 255/);
    }
  }

  await expectReadableField('Username', 'visible-player');
  await page.getByRole('button', { name: 'Select Username' }).click();
  await expect(page.getByText('Hello, visible-player!')).toBeVisible();
  await expectReadableField('Room Name', 'visible-room');
  expect(errors).toEqual([]);
});

test('touch players can toggle flag mode to flag and unflag cells', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = watchErrors(page);
  try {
    await loadGame(page);
    await page.getByRole('button', { name: 'Individual' }).click();
    await page.locator('canvas').click({ position: { x: 25, y: 125 } });
    await expect.poll(() => page.evaluate(() => minefield.minesPlaced)).toBe(true);
    const cellKey = await page.evaluate(() => [...minefield.board.values()].find(cell => !cell.revealed)?.cellKey);
    expect(cellKey).toBeTruthy();
    const [x, y] = cellKey.split('|').map(Number);
    const flagButton = page.getByRole('button', { name: /Flag mode/ });
    await flagButton.click();
    await expect(flagButton).toHaveAttribute('aria-pressed', 'true');
    await page.locator('canvas').click({ position: { x: 25 + 40 * x, y: 125 + 40 * y } });
    await expect.poll(() => page.evaluate(key => minefield.board.get(key).flagged, cellKey)).toBe(true);
    await page.locator('canvas').click({ position: { x: 25 + 40 * x, y: 125 + 40 * y } });
    await expect.poll(() => page.evaluate(key => minefield.board.get(key).flagged, cellKey)).toBe(false);
    await flagButton.click();
    await expect(flagButton).toHaveAttribute('aria-pressed', 'false');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});