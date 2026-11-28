const http = require('http');
const express = require('express');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const socketio = new Server(server, { maxHttpBufferSize: 100_000 });
const rooms = new Map();
const usernames = new Map();
const modes = { beginner: [9, 9, 10], intermediate: [16, 16, 40], expert: [30, 16, 99] };

app.use(express.static(path.join(__dirname, 'public')));

function validName(name) {
  return typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 40;
}

function roomList() {
  socketio.emit('update-room-list', [...rooms.keys()]);
}

function updatePlayers(room) {
  const players = Object.values(room.users).filter(user => !user.spectator);
  const roundInProgress = room.gameStarted && players.some(user => !user.gameOver);
  socketio.to(room.channel).emit('update-players-in-room', room.users, { roundInProgress });
  if (!room.gameStarted || !players.length || !players.every(user => user.gameOver)) return;
  const compare = (a, b) => {
    if (a.gameWon !== b.gameWon) return Number(a.gameWon) - Number(b.gameWon);
    if (!a.gameWon) {
      if (a.correctFlags !== b.correctFlags) return a.correctFlags - b.correctFlags;
      if (a.safeCellsRevealed !== b.safeCellsRevealed) return a.safeCellsRevealed - b.safeCellsRevealed;
    }
    return b.time - a.time;
  };
  const best = players.reduce((winner, user) => !winner || compare(user, winner) > 0 ? user : winner, null);
  for (const user of players) {
    user.overallWinner = compare(user, best) === 0;
  }
  socketio.to(room.channel).emit('update-players-in-room', room.users, { roundInProgress: false });
}

function resetRoom(room, sender) {
  room.gameStarted = false;
  for (const user of Object.values(room.users)) {
    const isLeader = user.leader;
    for (const key of Object.keys(user)) delete user[key];
    user.leader = isLeader;
    user.mines = 0;
  }
  // Automatic resets include the newly promoted leader; manual resets skip the
  // leader because their board has already been reset by the click handler.
  (sender ? sender.to(room.channel) : socketio.to(room.channel)).emit('reset-game-board', room.mode);
  updatePlayers(room);
}

function removeFromRoom(socket) {
  const room = rooms.get(socket.roomName);
  if (!room) return;
  socket.leave(room.channel);
  delete room.users[socket.username];
  if (!Object.keys(room.users).length) {
    rooms.delete(socket.roomName);
    roomList();
  } else {
    if (room.leader === socket.username) {
      room.leader = Object.keys(room.users).find(name => !room.users[name].spectator) || Object.keys(room.users)[0];
      room.users[room.leader].leader = true;
      socketio.to(usernames.get(room.leader)).emit('set-user-as-leader');
    }
    if (room.gameStarted && Object.values(room.users).every(user => user.spectator)) {
      resetRoom(room);
    } else {
      updatePlayers(room);
    }
  }
  socket.roomName = null;
  socket.emit('update-room-list', [...rooms.keys()]);
}

function currentRoom(socket, roomName) {
  return socket.username && socket.roomName === roomName ? rooms.get(roomName) : null;
}

function validBoard(positions, mode) {
  if (!positions || !Array.isArray(positions.mines) || typeof positions.safe !== 'string') return false;
  const [width, height, count] = modes[mode];
  const validCell = key => {
    if (typeof key !== 'string' || !/^(0|[1-9]\d*)\|(0|[1-9]\d*)$/.test(key)) return false;
    const [x, y] = key.split('|').map(Number);
    return x < width && y < height;
  };
  return validCell(positions.safe) && positions.mines.length === count &&
    positions.mines.every(validCell) && !positions.mines.includes(positions.safe) &&
    new Set(positions.mines).size === count;
}

function validMinesRemaining(value, mode) {
  const [width, height, mines] = modes[mode];
  return Number.isInteger(value) && value <= mines && value >= mines - width * height;
}

socketio.on('connection', socket => {
  socket.on('disconnect', () => {
    removeFromRoom(socket);
    if (socket.username && usernames.get(socket.username) === socket.id) usernames.delete(socket.username);
  });

  socket.on('user-created', username => {
    if (!validName(username) || socket.username || usernames.has(username)) {
      socket.emit('username-rejected', 'Choose a unique username (1–40 characters).');
      return;
    }
    socket.username = username;
    usernames.set(username, socket.id);
    socket.emit('username-accepted');
    socket.emit('update-room-list', [...rooms.keys()]);
  });

  socket.on('user-deleted', () => {
    removeFromRoom(socket);
    if (socket.username) usernames.delete(socket.username);
    socket.username = null;
  });

  socket.on('room-created', roomName => {
    if (!socket.username || socket.roomName || !validName(roomName) || rooms.has(roomName)) {
      socket.emit('room-error', 'Room name is invalid or already in use.');
      return;
    }
    const room = {
      channel: `room:${roomName}`, users: Object.create(null), leader: socket.username,
      gameStarted: false, mode: 'beginner'
    };
    room.users[socket.username] = { leader: true, mines: 0 };
    rooms.set(roomName, room);
    socket.roomName = roomName;
    socket.join(room.channel);
    socket.emit('room-created-success', roomName);
    roomList();
    updatePlayers(room);
  });

  socket.on('user-joined-room', roomName => {
    const room = rooms.get(roomName);
    if (!socket.username || !room || socket.roomName) {
      socket.emit('room-error', 'Cannot join that room.');
      return;
    }
    socket.roomName = roomName;
    socket.join(room.channel);
    if (!room.leader) room.leader = socket.username;
    room.users[socket.username] = {
      leader: room.leader === socket.username, mines: 0,
      ...(room.gameStarted ? { spectator: true } : {})
    };
    socket.emit('room-mode', room.mode);
    if (room.gameStarted) socket.emit('room-game-in-progress');
    updatePlayers(room);
  });

  socket.on('user-left-room', roomName => {
    if (currentRoom(socket, roomName)) removeFromRoom(socket);
  });

  socket.on('game-board-created', (username, roomName, positions) => {
    const room = currentRoom(socket, roomName);
    if (!room || room.leader !== socket.username || room.gameStarted || !validBoard(positions, room.mode)) return;
    room.gameStarted = true;
    for (const user of Object.values(room.users)) user.mines = positions.mines.length;
    socket.to(room.channel).emit('update-game-board', positions);
    updatePlayers(room);
  });

  socket.on('game-board-reset', (username, roomName, mode) => {
    const room = currentRoom(socket, roomName);
    if (!room || room.leader !== socket.username || !Object.hasOwn(modes, mode)) return;
    room.mode = mode;
    resetRoom(room, socket);
  });

  socket.on('game-cell-flagged', (username, roomName, minesRemaining) => {
    const room = currentRoom(socket, roomName);
    const user = room?.users[socket.username];
    if (!room?.gameStarted || !user || user.spectator || user.gameOver ||
        !validMinesRemaining(minesRemaining, room.mode)) return;
    user.mines = minesRemaining;
    updatePlayers(room);
  });

  socket.on('game-finished', (username, roomName, gameWon, minesRemaining, time, progress) => {
    const room = currentRoom(socket, roomName);
    const user = room?.users[socket.username];
    const seconds = Number(time);
    if (!room?.gameStarted || !user || user.spectator || user.gameOver ||
        typeof gameWon !== 'boolean' || !validMinesRemaining(minesRemaining, room.mode) ||
        !Number.isSafeInteger(seconds) || seconds < 0 || !progress || typeof progress !== 'object') return;
    const [width, height, mineCount] = modes[room.mode];
    const { correctFlags, safeCellsRevealed } = progress;
    if (!Number.isInteger(correctFlags) || correctFlags < 0 || correctFlags > mineCount ||
        correctFlags > mineCount - minesRemaining ||
        !Number.isInteger(safeCellsRevealed) || safeCellsRevealed < 0 ||
        safeCellsRevealed > width * height - mineCount ||
        (gameWon && safeCellsRevealed !== width * height - mineCount)) return;
    Object.assign(user, { gameOver: true, gameWon, mines: minesRemaining, time: seconds,
      correctFlags, safeCellsRevealed });
    updatePlayers(room);
  });
});

if (require.main === module) {
  server.listen(process.env.PORT || 3000, () => console.log(`listening on *:${server.address().port}`));
}

module.exports = { server, socketio };