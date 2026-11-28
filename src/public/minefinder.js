// Set up game objects
const app = new PIXI.Application();
app.stage.eventMode = 'static';
const Graphics = PIXI.Graphics;
const cellSize = 40;
let border = 5;
let minefield = new Minefield(app, cellSize, border);

// Set up Vue app and handle app logic
const socket = io();
const vuetify = Vuetify.createVuetify({
    theme: { themes: { light: { colors: { background: '#5f9ea0' } } } }
});
const vueApp = Vue.createApp({
    data() { return {
    gameModes: ["Individual", "Multiplayer"],
    gameStarted: false,
    roomInProgress: false,
    flagMode: false,
    loggedIn: false,
    modeSelected: null,
    players: {},
    roomList: [],
    roomName: "",
    roomNameForm: false,
    roomSelected: null,
    userIsLeader: false,
    username: null,
    usernameForm: false,
    errorMessage: ''
    }; },

    computed: {
        isSpectator() {
            return this.players[`${this.username} (you)`]?.spectator === true;
        },
        /**
         * Build a dictionary of all player statuses in the room.
         * Returned dict includes the following:
         *   1. Player Name (key)
         *   2. Mines remaining
         *   3. Game Status (LOST, WON, or blank to indicate in progress)
         *   4. Time (if player's game status is in a finished state)
         *   5. Whether or not the player is the room leader
         */
        playerStatuses : function () {
            let playerStatuses = {};
            Object.entries(this.players).forEach(([key, value]) => {
                playerStatuses[key] = {};
                playerStatuses[key]["mines"] = value["mines"];
                playerStatuses[key]["correctFlags"] = value["correctFlags"];
                playerStatuses[key]["safeCellsRevealed"] = value["safeCellsRevealed"];
                playerStatuses[key]["spectator"] = value["spectator"] === true;
                if ("gameOver" in value && value["gameOver"] == true){
                    playerStatuses[key]["gameOver"] = true;
                    playerStatuses[key]["time"] = value["time"];
                    playerStatuses[key]["gameWon"] = value["gameWon"] === true ? "WON" : "LOST";
                    playerStatuses[key]["overallWinner"] = value["overallWinner"] === true;
                } else {
                    playerStatuses[key]["gameOver"] = false;
                }
                if ("leader" in value && value["leader"] == true){
                    playerStatuses[key]["leader"] = true;
                } else {
                    playerStatuses[key]["leader"] = false;
                }
            });
            return playerStatuses;
        }
    },

    created() {
    socket.on('update-room-list', (rooms) => {
        console.log("this has been called with ", rooms);
        this.roomList = rooms;
    });

    socket.on('username-rejected', message => {
        this.loggedIn = false;
        this.errorMessage = message;
    });

    socket.on('username-accepted', () => {
        this.loggedIn = true;
        this.errorMessage = '';
    });

    socket.on('room-created-success', room => {
        this.roomSelected = room;
        this.errorMessage = '';
        updateHeaderControls();
    });

    socket.on('room-error', message => {
        this.errorMessage = message;
        this.roomSelected = null;
        this.userIsLeader = false;
    });

    socket.on('room-game-in-progress', () => {
        this.gameStarted = false;
    });

    socket.on('room-mode', mode => {
        minefield.createNewGame(mode);
        this.gameStarted = false;
        updateHeaderControls();
    });

    socket.on('reset-game-board', (mode) => {
        minefield.createNewGame(mode);
        this.gameStarted = false;
        this.errorMessage = '';
        updateHeaderControls();
    });

    socket.on('set-user-as-leader', () => {
        this.userIsLeader = true;
        updateHeaderControls();
    });

    socket.on('update-game-board', (minePositions) => {
        minefield.placeMines(minePositions);
        this.gameStarted = true;
        this.errorMessage = '';
    });

    socket.on('update-players-in-room', (playersDict, status) => {
        this.roomInProgress = status?.roundInProgress === true;
        let playerName = this.username + " (you)";
        this.players = { ...playersDict };
        if (Object.hasOwn(this.players, this.username)) {
            this.players[playerName] = this.players[this.username];
            delete this.players[this.username];
        }
        this.userIsLeader = this.players[playerName]?.leader === true;
        updateHeaderControls();
    });
    },
    methods: {
    createRoom() {
        this.errorMessage = '';
        socket.emit('room-created', this.roomName);
        // TODO [optional]: Don't allow a user to create a custom room, and instead manage room naming automatically
    },

    createUser() {
        this.errorMessage = '';
        socket.emit('user-created', this.username);
        // The server rejects duplicate usernames and reports an error to this client.
    },

    deselectGameMode(){
        this.modeSelected = null;
        if (this.roomSelected !== null){
            this.leaveRoom();
        }
        updateHeaderControls();
    },

    selectGameMode(mode) {
        this.modeSelected = mode;
        updateHeaderControls();
        console.log(mode);
    },

    selectRoom(room){
        this.roomSelected = room;
        this.errorMessage = '';
        updateHeaderControls();
        socket.emit('user-joined-room', this.roomSelected, this.username);
        console.log(this.username, 'joined ', this.roomSelected);
    },

    leaveRoom(){
        socket.emit('user-left-room', this.roomSelected, this.username);
        this.userIsLeader = false;
        this.roomSelected = null;
        this.errorMessage = '';
        this.gameStarted = false;
        this.roomInProgress = false;
        this.players = {};
        this.flagMode = false;
        minefield.createNewGame();
        updateHeaderControls();
    },

    logOut(){
        this.loggedIn = false;
        this.username = null;
        socket.emit('user-deleted');
    },

    validateRoom(){
        // TODO: Turn roomList into a set for faster lookup.
        return !(this.roomList.includes(this.roomName));
    }
    }
}).use(vuetify).mount('#app');



// Example of how to override tint for a particular cell
// minefield.board.get(minefield.getCellKey(border + cellSize - 1, border + cellSize - 1)).square.on('mouseenter', function() {
//     this.tint = 0x00FF00;
// });

// Append game container to page and handle game logic
const gameDiv = document.querySelector('#game');
gameDiv.appendChild(app.view);

function updateHeaderControls() {
    const canControl = vueApp.roomSelected === null || vueApp.userIsLeader;
    const header = minefield.header;
    for (const button of [header.beginnerButton, header.intermediateButton,
                          header.expertButton, header.newGameButton]) {
        button.visible = canControl;
    }
}

// On left click, reveal cells on game board
app.stage.on('mouseup', function(mouseData) {
    const { x, y } = mouseData.data.global;
    const userMayControlGame = vueApp.roomSelected === null || vueApp.userIsLeader;
    // Guests can see the timer and mine counter, but cannot use header controls.
    if (!userMayControlGame && y < minefield.headerHeight + minefield.border * 2) return;
    if (vueApp.flagMode && vueApp.gameStarted) {
        flagAt(x, y);
        return;
    }
    if (userMayControlGame || vueApp.gameStarted){
        let gameStarted = minefield.routeClick(x, y, userMayControlGame);
        updateHeaderControls();
        // If lead player has started the game, emit minefield positions to all players in the room.
        if (gameStarted){
            if (vueApp.roomSelected !== null && !vueApp.gameStarted){
                socket.emit('game-board-created', vueApp.username, vueApp.roomSelected, minefield.minePositions);
            }
            vueApp.gameStarted = true; // Must start the game also for 'individual' players
        } else {
            if (vueApp.roomSelected !== null && minefield.gameOver){
                // The user is in a room and has either lost or won, emit their status to all other players.
                socket.emit('game-finished',
                            vueApp.username,
                            vueApp.roomSelected,
                            minefield.gameWon,
                            minefield.minesRemaining,
                            minefield.header.timer.gameTimerText.text,
                            minefield.result);
            } else if (vueApp.roomSelected !== null && !minefield.gameOver){
                // The leader has clicked 'New Game' or selected a new mode.
                socket.emit('game-board-reset', vueApp.username, vueApp.roomSelected, minefield.mode);
            }
            vueApp.gameStarted = false;
        }
    }
});

// On right click, flag a cell
function flagAt(x, y) {
    if (vueApp.gameStarted){
        let cellFlagged = minefield.flagCell(x, y);
        if (vueApp.roomSelected !== null && cellFlagged){
            socket.emit('game-cell-flagged',
                        vueApp.username,
                        vueApp.roomSelected,
                        minefield.mines - minefield.flaggedCells);
        }
    }
}

app.stage.on('rightdown', function(mouseData) {
    flagAt(mouseData.data.global.x, mouseData.data.global.y);
});

// Prevent context menu on right click
app.view.addEventListener('contextmenu', (e) => {
    console.log("contextmenu", e)
    e.preventDefault();
});

// Example of how to use socket from minefinder.js (note that 'socket' var is already defined in index.html)
socket.on('update-room-list', (rooms) => {
    console.log("[socket log from minefinder.js] this has been called with ", rooms);
});
