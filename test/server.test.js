const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { server, socketio } = require('../src/index');

const clients = [];
const start = new Promise(resolve => server.listen(0, resolve));

after(async () => {
  for (const client of clients) client.disconnect();
  await new Promise(resolve => socketio.close(resolve));
});

async function connect() {
  await start;
  const client = io(`http://localhost:${server.address().port}`, { reconnection: false });
  clients.push(client);
  await event(client, 'connect');
  return client;
}

function event(client, name) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), 2000);
    client.once(name, (...args) => { clearTimeout(timeout); resolve(args[0]); });
  });
}

function playerUpdate(client, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      client.off('update-players-in-room', onUpdate);
      reject(new Error('Timed out waiting for player update'));
    }, 2000);
    function onUpdate(players) {
      if (!predicate(players)) return;
      clearTimeout(timeout);
      client.off('update-players-in-room', onUpdate);
      resolve(players);
    }
    client.on('update-players-in-room', onUpdate);
  });
}

async function register(client, name) {
  const updated = event(client, 'update-room-list');
  client.emit('user-created', name);
  await updated;
}

async function join(client, room) {
  const updated = event(client, 'update-players-in-room');
  client.emit('user-joined-room', room, 'spoofed');
  return updated;
}

test('serves the game and blocks duplicate usernames', async () => {
  const first = await connect();
  const second = await connect();
  const response = await fetch(`http://localhost:${server.address().port}/`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Minefinder|Select Mode/);
  await register(first, 'same-name');
  const rejection = event(second, 'username-rejected');
  second.emit('user-created', 'same-name');
  assert.match(await rejection, /unique/);
  const error = event(second, 'room-error');
  second.emit('room-created', 'unauthorized');
  await error;
});

test('enforces room membership and leadership, cleans up on disconnect', async () => {
  const leader = await connect();
  const guest = await connect();
  await register(leader, 'leader');
  await register(guest, 'guest');
  const list = event(leader, 'update-room-list');
  leader.emit('room-created', 'test-room');
  assert.deepEqual(await list, ['test-room']);
  let players = await join(guest, 'test-room');
  assert.equal(players.leader.leader, true);
  assert.equal(players.guest.leader, false);

  guest.emit('game-board-reset', 'leader', 'test-room', 'expert');
  guest.emit('game-cell-flagged', 'leader', 'test-room', -99);
  const updated = event(guest, 'update-players-in-room');
  leader.emit('game-board-reset', 'leader', 'test-room', 'intermediate');
  players = await updated;
  assert.equal(players.leader.mines, 0);
  assert.equal(players.guest.mines, 0);

  leader.emit('game-board-created', 'leader', 'test-room', { safe: '0|0', mines: ['0|0'] });
  const rejected = event(leader, 'room-error');
  leader.emit('room-created', 'test-room');
  await rejected;

  const mines = [];
  for (let x = 0; x < 16 && mines.length < 40; x++) {
    for (let y = 0; y < 16 && mines.length < 40; y++) {
      if (x || y) mines.push(`${x}|${y}`);
    }
  }
  const board = event(guest, 'update-game-board');
  leader.emit('game-board-created', 'guest', 'test-room', { safe: '0|0', mines });
  assert.equal((await board).mines.length, 40);

  const allFlagged = playerUpdate(leader, users => users.guest?.mines === -216);
  guest.emit('game-cell-flagged', 'guest', 'test-room', -216);
  players = await allFlagged;
  assert.equal(players.guest.mines, -216);

  const spectator = await connect();
  await register(spectator, 'late');
  const notice = event(spectator, 'room-game-in-progress');
  players = await join(spectator, 'test-room');
  await notice;
  assert.equal(players.late.spectator, true);
  spectator.emit('game-finished', 'leader', 'test-room', true, 0, 1);
  const finished = playerUpdate(guest, users => users.guest?.gameOver === true);
  guest.emit('game-finished', 'leader', 'test-room', false, 4, '5', { correctFlags: 0, safeCellsRevealed: 100 });
  players = await finished;
  assert.equal(players.guest.gameOver, true);
  assert.equal(players.leader.gameOver, undefined);
  const winners = playerUpdate(guest, users => users.leader?.overallWinner !== undefined);
  leader.emit('game-finished', 'leader', 'test-room', true, 2, '6', { correctFlags: 0, safeCellsRevealed: 216 });
  const result = await winners;
  assert.equal(result.leader.overallWinner, true);
  assert.equal(result.guest.overallWinner, false);
  assert.equal(result.late.overallWinner, undefined);

  const restarted = playerUpdate(guest, users => users.late?.spectator === undefined);
  leader.emit('game-board-reset', 'leader', 'test-room', 'beginner');
  players = await restarted;
  assert.equal(players.late.mines, 0);
  assert.equal(players.guest.gameOver, undefined);

  const promoted = event(guest, 'set-user-as-leader');
  leader.disconnect();
  await promoted;
  const newList = event(guest, 'update-room-list');
  guest.emit('user-left-room', 'test-room');
  await newList;
  const empty = event(spectator, 'update-room-list');
  spectator.emit('user-left-room', 'test-room');
  assert.deepEqual(await empty, []);
});

test('when all players lose, rank correct flags, then safe cells, then time and allow ties', async () => {
  const leader = await connect();
  const guest = await connect();
  await register(leader, 'rank-leader');
  await register(guest, 'rank-guest');
  const created = event(leader, 'room-created-success');
  leader.emit('room-created', 'rank-room');
  await created;
  await join(guest, 'rank-room');
  const mines = Array.from({ length: 10 }, (_, i) => `${i % 8 + 1}|1`);
  // Use unique valid positions.
  mines[8] = '1|2';
  mines[9] = '2|2';
  const board = event(guest, 'update-game-board');
  leader.emit('game-board-created', 'rank-leader', 'rank-room', { safe: '0|0', mines });
  await board;

  const invalid = playerUpdate(leader, users => users['rank-guest']?.gameOver === true);
  guest.emit('game-finished', 'rank-guest', 'rank-room', false, 8, '5', { correctFlags: 3, safeCellsRevealed: 20 });
  // Invalid: 3 correct flags cannot fit within 2 flags placed.
  guest.emit('game-finished', 'rank-guest', 'rank-room', false, 7, '5', { correctFlags: 3, safeCellsRevealed: 20 });
  let players = await invalid;
  assert.equal(players['rank-guest'].mines, 7);
  const winners = playerUpdate(guest, users => users['rank-leader']?.overallWinner !== undefined);
  leader.emit('game-finished', 'rank-leader', 'rank-room', false, 5, '1', { correctFlags: 2, safeCellsRevealed: 60 });
  players = await winners;
  assert.equal(players['rank-guest'].overallWinner, true);
  assert.equal(players['rank-leader'].overallWinner, false);

  const reset = playerUpdate(guest, users => users['rank-leader']?.gameOver === undefined);
  leader.emit('game-board-reset', 'rank-leader', 'rank-room', 'beginner');
  await reset;
  const nextBoard = event(guest, 'update-game-board');
  leader.emit('game-board-created', 'rank-leader', 'rank-room', { safe: '0|0', mines });
  await nextBoard;
  const guestDone = playerUpdate(leader, users => users['rank-guest']?.gameOver === true);
  guest.emit('game-finished', 'rank-guest', 'rank-room', false, 8, '8', { correctFlags: 2, safeCellsRevealed: 20 });
  await guestDone;
  const best = playerUpdate(guest, users => users['rank-leader']?.overallWinner !== undefined);
  leader.emit('game-finished', 'rank-leader', 'rank-room', false, 7, '10', { correctFlags: 2, safeCellsRevealed: 21 });
  players = await best;
  assert.equal(players['rank-leader'].overallWinner, true);
  assert.equal(players['rank-guest'].overallWinner, false);

  const resetAgain = playerUpdate(guest, users => users['rank-leader']?.gameOver === undefined);
  leader.emit('game-board-reset', 'rank-leader', 'rank-room', 'beginner');
  await resetAgain;
  const lastBoard = event(guest, 'update-game-board');
  leader.emit('game-board-created', 'rank-leader', 'rank-room', { safe: '0|0', mines });
  await lastBoard;
  const guestFinished = playerUpdate(leader, users => users['rank-guest']?.gameOver === true);
  guest.emit('game-finished', 'rank-guest', 'rank-room', false, 8, '10', { correctFlags: 2, safeCellsRevealed: 20 });
  await guestFinished;
  const faster = playerUpdate(guest, users => users['rank-leader']?.overallWinner !== undefined);
  leader.emit('game-finished', 'rank-leader', 'rank-room', false, 8, '9', { correctFlags: 2, safeCellsRevealed: 20 });
  players = await faster;
  assert.equal(players['rank-leader'].overallWinner, true);
  assert.equal(players['rank-guest'].overallWinner, false);

  const finalReset = playerUpdate(guest, users => users['rank-leader']?.gameOver === undefined);
  leader.emit('game-board-reset', 'rank-leader', 'rank-room', 'beginner');
  await finalReset;
  const tieBoard = event(guest, 'update-game-board');
  leader.emit('game-board-created', 'rank-leader', 'rank-room', { safe: '0|0', mines });
  await tieBoard;
  const tiedGuest = playerUpdate(leader, users => users['rank-guest']?.gameOver === true);
  guest.emit('game-finished', 'rank-guest', 'rank-room', false, 8, '9', { correctFlags: 2, safeCellsRevealed: 20 });
  await tiedGuest;
  const tied = playerUpdate(guest, users => users['rank-leader']?.overallWinner !== undefined);
  leader.emit('game-finished', 'rank-leader', 'rank-room', false, 8, '9', { correctFlags: 2, safeCellsRevealed: 20 });
  players = await tied;
  assert.equal(players['rank-leader'].overallWinner, true);
  assert.equal(players['rank-guest'].overallWinner, true);

  leader.disconnect();
  guest.disconnect();
});

test('room creation joins its owner and disconnect removes the room', async () => {
  const owner = await connect();
  const observer = await connect();
  await register(owner, 'atomic-owner');
  await register(observer, 'atomic-observer');
  const created = event(owner, 'room-created-success');
  const available = event(observer, 'update-room-list');
  owner.emit('room-created', 'temporary-room');
  assert.equal(await created, 'temporary-room');
  assert.deepEqual(await available, ['temporary-room']);
  const rejected = event(owner, 'room-error');
  owner.emit('room-created', 'second-room');
  await rejected;
  const emptied = event(observer, 'update-room-list');
  owner.disconnect();
  assert.deepEqual(await emptied, []);
});

test('last active player leaving resets a spectator-only room before promotion', async () => {
  const leader = await connect();
  const spectator = await connect();
  await register(leader, 'orphan-leader');
  await register(spectator, 'orphan-spectator');
  const created = event(leader, 'room-created-success');
  leader.emit('room-created', 'orphan-room');
  await created;
  const mines = [...Array.from({ length: 8 }, (_, i) => `${i + 1}|1`), '1|2', '2|2'];
  const started = playerUpdate(leader, users => users['orphan-leader']?.mines === 10);
  leader.emit('game-board-created', 'orphan-leader', 'orphan-room', { safe: '0|0', mines });
  await started;
  const notice = event(spectator, 'room-game-in-progress');
  const joining = join(spectator, 'orphan-room');
  await notice;
  assert.equal((await joining)['orphan-spectator'].spectator, true);
  const promotion = event(spectator, 'set-user-as-leader');
  const reset = event(spectator, 'reset-game-board');
  const players = playerUpdate(spectator, users => users['orphan-spectator']?.spectator === undefined);
  leader.disconnect();
  await promotion;
  assert.equal(await reset, 'beginner');
  assert.equal((await players)['orphan-spectator'].leader, true);
  const another = await connect();
  await register(another, 'orphan-newcomer');
  const joinUpdate = join(another, 'orphan-room');
  assert.equal((await joinUpdate)['orphan-newcomer'].spectator, undefined);
  another.disconnect();
  spectator.disconnect();
});

test('spectators see whether the room round is active or finished', async () => {
  const leader = await connect();
  const spectator = await connect();
  await register(leader, 'status-leader');
  await register(spectator, 'status-spectator');
  const created = event(leader, 'room-created-success');
  leader.emit('room-created', 'status-room');
  await created;
  const mines = [...Array.from({ length: 8 }, (_, i) => `${i + 1}|1`), '1|2', '2|2'];
  const started = playerUpdate(leader, users => users['status-leader']?.mines === 10);
  leader.emit('game-board-created', 'status-leader', 'status-room', { safe: '0|0', mines });
  await started;
  const active = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Missing active room status')), 2000);
    spectator.once('update-players-in-room', (users, status) => {
      clearTimeout(timeout);
      resolve({ users, status });
    });
  });
  spectator.emit('user-joined-room', 'status-room');
  const current = await active;
  assert.equal(current.users['status-spectator'].spectator, true);
  assert.equal(current.status.roundInProgress, true);
  const finished = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Missing finished room status')), 2000);
    const onUpdate = (users, status) => {
      if (status?.roundInProgress !== false) return;
      clearTimeout(timeout);
      spectator.off('update-players-in-room', onUpdate);
      resolve(status);
    };
    spectator.on('update-players-in-room', onUpdate);
  });
  leader.emit('game-finished', 'status-leader', 'status-room', false, 10, '4',
    { correctFlags: 0, safeCellsRevealed: 1 });
  assert.equal((await finished).roundInProgress, false);
  leader.disconnect();
  spectator.disconnect();
});