// Firebase imports
import { doc, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot, collection, query, where } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

// --- CONSTANTS ---
const TILE_SIZE = 32;
const GAME_WIDTH = 600;
const GAME_HEIGHT = 480;

// Tile types
const TILES = {
    FLOOR: 0,
    WALL: 1,
    PORTAL_DUNGEON: 2,
    PORTAL_CITY: 3,
    GRASS: 4,
    TREE: 5,
    SHOP: 6,
};

const COLORS = {
    // ... (Colors are now mostly used for UI, not entities)
    PORTAL: '#9b59b6',
    GOLD: '#f5a623',
    POTION: '#e74c3c',
    MINIMAP_BG: 'rgba(0, 0, 0, 0.7)',
    MINIMAP_PLAYER: '#00ff00',
    MINIMAP_ENEMY: '#ff0000',
    MINIMAP_WALL: '#ffffff',
    MINIMAP_NPC: '#0000ff',
};

// --- GAME CLASS (Main Controller) ---
export class Game {
    constructor(appId, db, userId) {
        // Firebase
        this.appId = appId;
        this.db = db;
        this.userId = userId;
        this.playerDocRef = doc(this.db, `artifacts/${this.appId}/users/${this.userId}/playerState/gameState`);

        // Canvas & Context
        this.canvas = document.getElementById('gameCanvas');
        this.ctx = this.canvas.getContext('2d');
        this.canvas.width = GAME_WIDTH;
        this.canvas.height = GAME_HEIGHT;
        this.ctx.imageSmoothingEnabled = false; // Keep pixel art sharp

        // Game State
        this.gameLoopId = null;
        this.keysPressed = {};
        this.isShopOpen = false;
        this.isPaused = false;
        this.currentQuest = null;

        // Core Components
        this.assetManager = new AssetManager();
        this.world = new World(this);
        this.player = new Player(300, 300, this);
        this.minimap = new Minimap(this, 10, 10, 100, 100);
        this.camera = {
            x: 0,
            y: 0,
            width: GAME_WIDTH,
            height: GAME_HEIGHT,
            follow: this.player
        };
        
        // Entities (now managed by World)
        this.entities = []; // All entities (player, enemies, npcs)
        this.pickups = []; // Gold, potions, etc.

        // DOM Elements
        this.dom = {
            locationTitle: document.getElementById('locationTitle'),
            messageLog: document.getElementById('messageLog'),
            gameOverModal: document.getElementById('gameOverModal'),
            shopModal: document.getElementById('shopModal'),
            playerHPText: document.getElementById('playerHP'),
            playerHPBar: document.getElementById('playerHPBar'),
            playerMPText: document.getElementById('playerMP'),
            playerMPBar: document.getElementById('playerMPBar'),
            playerXPText: document.getElementById('playerXP'),
            playerXPBar: document.getElementById('playerXPBar'),
            playerLevelText: document.getElementById('playerLevel'),
            playerGoldText: document.getElementById('playerGold'),
            playerPotionsText: document.getElementById('playerPotions'),
            respawnBtn: document.getElementById('respawnBtn'),
            buyHealBtn: document.getElementById('buyHealBtn'),
            buyPotionBtn: document.getElementById('buyPotionBtn'),
            buySwordBtn: document.getElementById('buySwordBtn'),
            closeShopBtn: document.getElementById('closeShopBtn'),
            questBtn: document.getElementById('questBtn'),
            shopMessage: document.getElementById('shopMessage'),
            questBox: document.getElementById('questBox'),
            questInfo: document.getElementById('questInfo'),
            questTitle: document.getElementById('questTitle'),
            questProgress: document.getElementById('questProgress'),
            noQuest: document.getElementById('noQuest'),
        };
    }

    async init() {
        this.logMessage("Loading assets...", "text-gray-500");
        await this.assetManager.loadAssets();
        this.logMessage("Assets loaded.", "text-gray-500");
        
        this.addListeners();
        
        await this.loadGameState(); // Load data from Firestore
        
        this.world.loadZone(this.player.currentZone);
        this.entities.push(this.player);

        this.updateUI();
        this.updateQuestUI();
        this.logMessage("Welcome! Use Arrow Keys to move.", "text-green-300");
        this.startGameLoop();
    }

    addListeners() {
        window.addEventListener('keydown', (e) => {
            if (this.isPaused) return;
            this.keysPressed[e.key] = true;
            if (e.key === 'p' || e.key === 'P') this.player.usePotion();
            if (e.key === ' ' || e.key === 'Spacebar') this.player.attack();
        });
        window.addEventListener('keyup', (e) => { this.keysPressed[e.key] = false; });

        this.dom.respawnBtn.addEventListener('click', () => this.respawnPlayer());
        this.dom.buyHealBtn.addEventListener('click', () => this.buyHeal());
        this.dom.buyPotionBtn.addEventListener('click', () => this.buyPotion());
        this.dom.buySwordBtn.addEventListener('click', () => this.buySwordUpgrade());
        this.dom.closeShopBtn.addEventListener('click', () => this.closeShop());
        this.dom.questBtn.addEventListener('click', () => this.handleQuestInteraction());
    }

    startGameLoop() {
        if (!this.gameLoopId) {
            let lastTime = 0;
            const loop = (timestamp) => {
                const deltaTime = (timestamp - lastTime) / 1000;
                lastTime = timestamp;

                if (!this.isPaused) {
                    this.update(deltaTime);
                    this.render();
                }
                this.gameLoopId = requestAnimationFrame(loop);
            };
            this.gameLoopId = requestAnimationFrame(loop);
        }
    }
    
    pauseGame() {
        this.isPaused = true;
        this.keysPressed = {}; // Clear keys
    }
    
    resumeGame() {
        this.isPaused = false;
        this.startGameLoop();
    }

    update(deltaTime) {
        // Update all entities
        [...this.entities, ...this.pickups].forEach(e => e.update(deltaTime, this.world));
        
        // Handle collisions
        this.checkCollisions();
        
        // Remove dead entities
        this.entities = this.entities.filter(e => !e.isDead);
        this.pickups = this.pickups.filter(p => !p.isPickedUp);

        this.updateCamera();
    }

    render() {
        this.ctx.save();
        // Fill background (in case map doesn't cover all)
        this.ctx.fillStyle = '#000';
        this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
        
        // --- WORLD SPACE (moves with camera) ---
        this.ctx.translate(-this.camera.x, -this.camera.y);

        // Draw world
        this.world.draw(this.ctx, this.camera);

        // Draw entities (pickups first, then entities)
        const renderQueue = [...this.pickups, ...this.entities];
        // Sort by Y-coordinate for pseudo-3D look
        renderQueue.sort((a, b) => (a.y + a.height) - (b.y + b.height));
        renderQueue.forEach(e => e.draw(this.ctx));
        
        this.ctx.restore();
        // --- END WORLD SPACE ---

        // --- SCREEN SPACE (static UI) ---
        this.minimap.draw(this.ctx);
    }
    
    updateCamera() {
        this.camera.x = Math.floor(this.player.x - (this.canvas.width / 2));
        this.camera.y = Math.floor(this.player.y - (this.canvas.height / 2));

        // Clamp camera to world boundaries
        const worldPixelWidth = this.world.width * TILE_SIZE;
        const worldPixelHeight = this.world.height * TILE_SIZE;
        
        this.camera.x = Math.max(0, Math.min(this.camera.x, worldPixelWidth - this.camera.width));
        this.camera.y = Math.max(0, Math.min(this.camera.y, worldPixelHeight - this.camera.height));
    }
    
    checkCollisions() {
        // Player vs Pickups
        this.pickups.forEach((item) => {
            if (rectIntersect(this.player, item)) {
                item.collect(this.player);
            }
        });

        // Player vs NPCs
        this.entities.forEach(e => {
            if (e instanceof NPC && rectIntersect(this.player, e)) {
                this.openShop(e);
                // Nudge player back
                this.player.x -= this.player.dx;
                this.player.y -= this.player.dy;
            }
        });
        
        // Player vs Portals (Tile-based)
        const playerTile = this.world.getTileAt(this.player.x + this.player.width/2, this.player.y + this.player.height/2);
        if (playerTile.type === TILES.PORTAL_DUNGEON) {
            this.changeZone('dungeon', playerTile.targetX, playerTile.targetY);
        } else if (playerTile.type === TILES.PORTAL_CITY) {
            this.changeZone('city', playerTile.targetX, playerTile.targetY);
        }
    }
    
    changeZone(zoneName, targetX, targetY) {
        this.logMessage(`Entering ${zoneName}...`, 'text-purple-300');
        this.player.currentZone = zoneName;
        this.world.loadZone(zoneName); // This will clear entities and add new ones
        
        this.player.x = targetX * TILE_SIZE;
        this.player.y = targetY * TILE_SIZE;
        this.entities.push(this.player); // Re-add player to new entity list
        
        this.dom.locationTitle.textContent = zoneName.toUpperCase();
        
        // Respawn enemies if entering dungeon
        if (zoneName === 'dungeon' && this.world.getEntitiesByType(Slime).length === 0) {
            this.world.spawnEnemies();
        }
    }
    
    // --- QUESTS ---
    updateQuest(type, id) {
        if (!this.currentQuest || this.currentQuest.complete) return;
        
        if (type === 'kill' && id === this.currentQuest.targetId) {
            this.currentQuest.current++;
            if (this.currentQuest.current >= this.currentQuest.goal) {
                this.currentQuest.current = this.currentQuest.goal;
                this.currentQuest.complete = true;
                this.logMessage(`Quest complete: ${this.currentQuest.title}!`, 'text-yellow-300');
            }
            this.updateQuestUI();
        }
    }
    
    updateQuestUI() {
        if (this.currentQuest) {
            this.dom.questInfo.classList.remove('hidden');
            this.dom.noQuest.classList.add('hidden');
            this.dom.questTitle.textContent = this.currentQuest.title;
            this.dom.questProgress.textContent = `${this.currentQuest.current} / ${this.currentQuest.goal}`;
            if (this.currentQuest.complete) {
                this.dom.questProgress.textContent += " (Complete)";
                this.dom.questProgress.classList.add('text-green-400');
            } else {
                 this.dom.questProgress.classList.remove('text-green-400');
            }
        } else {
            this.dom.questInfo.classList.add('hidden');
            this.dom.noQuest.classList.remove('hidden');
        }
    }
    
    handleQuestInteraction() {
        if (!this.currentQuest) {
            // Give quest
            this.currentQuest = {
                id: 'killSlimes',
                title: 'Slay 5 Slimes',
                targetId: 'slime',
                goal: 5,
                current: 0,
                complete: false,
                rewardGold: 100,
                rewardXp: 50
            };
            this.dom.shopMessage.textContent = "The dungeon is full of slimes. Clear out 5 of them and I'll reward you!";
            this.dom.questBtn.textContent = "QUEST (IN PROGRESS)";
            this.updateQuestUI();
        } else if (this.currentQuest.complete) {
            // Give reward
            this.dom.shopMessage.textContent = `Great work! Here's your reward.`;
            this.player.gold += this.currentQuest.rewardGold;
            this.player.addXP(this.currentQuest.rewardXp);
            this.logMessage(`Quest reward: ${this.currentQuest.rewardGold} Gold, ${this.currentQuest.rewardXp} XP!`, 'text-yellow-300');
            this.currentQuest = null; // Quest finished
            this.dom.questBtn.classList.add('hidden');
            this.updateQuestUI();
            this.updateUI();
        } else {
            // Quest in progress
             this.dom.shopMessage.textContent = `You still need to defeat ${this.currentQuest.goal - this.currentQuest.current} more slime(s).`;
        }
    }

    // --- UI & STATE ---

    updateUI() {
        this.dom.playerHPText.textContent = `${this.player.hp} / ${this.player.maxHp}`;
        this.dom.playerMPText.textContent = `${this.player.mp} / ${this.player.maxMp}`;
        this.dom.playerXPText.textContent = `${this.player.xp} / ${this.player.nextLevelXp}`;
        this.dom.playerLevelText.textContent = this.player.level;
        this.dom.playerGoldText.textContent = this.player.gold;
        this.dom.playerPotionsText.textContent = this.player.potions;
        
        this.dom.playerHPBar.style.width = `${(this.player.hp / this.player.maxHp) * 100}%`;
        this.dom.playerMPBar.style.width = `${(this.player.mp / this.player.maxMp) * 100}%`;
        this.dom.playerXPBar.style.width = `${(this.player.xp / this.player.nextLevelXp) * 100}%`;
        
        // Update shop button
        const cost = 50 * (this.player.attackUpgrades + 1);
        this.dom.buySwordBtn.textContent = `UPGRADE SWORD (${cost} GOLD)`;
    }

    logMessage(message, customClass = 'text-gray-300') {
        const p = document.createElement('p');
        p.textContent = message;
        p.className = customClass;
        this.dom.messageLog.insertBefore(p, this.dom.messageLog.firstChild);
        if (this.dom.messageLog.children.length > 50) {
            this.dom.messageLog.removeChild(this.dom.messageLog.lastChild);
        }
    }

    openShop(npc) {
        if (this.isShopOpen) return;
        this.isShopOpen = true;
        this.isPaused = true;
        this.dom.shopModal.classList.remove('hidden');
        
        if (this.currentQuest) {
            this.dom.questBtn.classList.remove('hidden');
            if (this.currentQuest.complete) {
                this.dom.questBtn.textContent = "QUEST (COMPLETE)";
                this.dom.shopMessage.textContent = "Ah, you're back! Well done!";
            } else {
                this.dom.questBtn.textContent = "QUEST (IN PROGRESS)";
                this.dom.shopMessage.textContent = "Back so soon? Those slimes won't defeat themselves!";
            }
        } else {
             this.dom.questBtn.classList.remove('hidden');
             this.dom.questBtn.textContent = "TALK (NEW QUEST)";
             this.dom.shopMessage.textContent = "Welcome, adventurer! Need anything?";
        }
        
        this.logMessage("You approach the shopkeeper.", 'text-green-300');
    }

    closeShop() {
        this.isShopOpen = false;
        this.isPaused = false;
        this.dom.shopModal.classList.add('hidden');
        this.saveGameState(); // Save on shop close
    }

    buyHeal() {
        if (this.player.gold >= 10) {
            if (this.player.hp === this.player.maxHp) {
                this.logMessage("You are already at full health.", 'text-gray-400');
                this.dom.shopMessage.textContent = "You're already at full health!";
                return;
            }
            this.player.gold -= 10;
            this.player.hp = this.player.maxHp;
            this.updateUI();
            this.logMessage("HP restored for 10 gold.", 'text-green-300');
            this.dom.shopMessage.textContent = "All patched up!";
        } else {
            this.logMessage("Not enough gold.", 'text-red-400');
            this.dom.shopMessage.textContent = "Sorry, not enough gold for that.";
        }
    }
    
    buyPotion() {
        if (this.player.gold >= 25) {
            this.player.gold -= 25;
            this.player.potions++;
            this.updateUI();
            this.logMessage("Bought 1 Potion for 25 gold.", 'text-green-300');
            this.dom.shopMessage.textContent = "Here you go. Use it wisely!";
        } else {
            this.logMessage("Not enough gold.", 'text-red-400');
            this.dom.shopMessage.textContent = "Sorry, not enough gold for that.";
        }
    }

    buySwordUpgrade() {
        const cost = 50 * (this.player.attackUpgrades + 1);
        if (this.player.gold >= cost) {
            this.player.gold -= cost;
            this.player.attackUpgrades += 2;
            this.logMessage(`Your sword feels stronger! Attack +2.`, 'text-yellow-300');
            this.dom.shopMessage.textContent = "I've sharpened that blade for you!";
            this.updateUI();
        } else {
            this.logMessage(`Not enough gold. You need ${cost} gold.`, 'text-red-400');
            this.dom.shopMessage.textContent = "That's a fine upgrade, but you can't afford it.";
        }
    }

    playerDie() {
        this.logMessage("You have been defeated...", 'text-red-400');
        this.pauseGame();
        this.dom.gameOverModal.classList.remove('hidden');
        this.saveGameState(); // Save progress on death
    }

    respawnPlayer() {
        this.dom.gameOverModal.classList.add('hidden');
        this.logMessage("You lose half your gold and awaken in the city.");
        this.player.gold = Math.floor(this.player.gold / 2);
        this.player.hp = Math.max(1, Math.floor(this.player.maxHp / 2));
        
        const spawn = this.world.getSpawnPoint('city');
        this.player.x = spawn.x * TILE_SIZE;
        this.player.y = spawn.y * TILE_SIZE;
        
        this.changeZone('city', spawn.x, spawn.y);
        
        this.player.isDead = false;
        this.updateUI();
        this.resumeGame();
    }

    // --- FIRESTORE ---
    async saveGameState() {
        this.logMessage("Saving game...", "text-gray-500");
        try {
            const state = this.player.getState();
            state.quest = this.currentQuest; // Save quest state
            await setDoc(this.playerDocRef, state);
            this.logMessage("Game saved.", "text-gray-500");
        } catch (error) {
            console.error("Error saving game state:", error);
            this.logMessage("Error: Could not save game.", "text-red-400");
        }
    }

    async loadGameState() {
        this.logMessage("Loading game data...", "text-gray-500");
        try {
            const docSnap = await getDoc(this.playerDocRef);
            if (docSnap.exists()) {
                const data = docSnap.data();
                this.player.setState(data);
                this.currentQuest = data.quest || null;
                this.logMessage("Game loaded successfully.", "text-green-300");
            } else {
                this.logMessage("No save data found. Starting new game.", "text-yellow-300");
                await this.saveGameState(); // Create initial save
            }
        } catch (error) {
            console.error("Error loading game state:", error);
            this.logMessage("Error: Could not load save data.", "text-red-400");
        }
    }
}

// --- ASSET MANAGER ---
class AssetManager {
    constructor() {
        this.assets = new Map();
    }

    async loadAssets() {
        // Programmatically create sprites
        this.assets.set('player', this.createPlayerSprite());
        this.assets.set('slime', this.createSlimeSprite());
        this.assets.set('npc', this.createNpcSprite());
        this.assets.set('tiles', this.createTileSprites());
        this.assets.set('sword', this.createSwordSprite());
        // Add more assets here
        return Promise.resolve();
    }

    getAsset(key) {
        return this.assets.get(key);
    }
    
    createTileSprites() {
        const T = TILE_SIZE;
        const canvas = document.createElement('canvas');
        canvas.width = T * 10; // 10 tiles in the sheet
        canvas.height = T;
        const ctx = canvas.getContext('2d');
        
        // [0] FLOOR (Dungeon)
        ctx.fillStyle = '#4a3b2a';
        ctx.fillRect(0, 0, T, T);
        
        // [1] WALL (Dungeon)
        ctx.fillStyle = '#555';
        ctx.fillRect(T, 0, T, T);
        ctx.fillStyle = '#666';
        ctx.fillRect(T+4, 4, T-8, T-8);
        
        // [2] PORTAL_DUNGEON
        ctx.fillStyle = COLORS.PORTAL;
        ctx.fillRect(T*2, 0, T, T);
        
        // [3] PORTAL_CITY
        ctx.fillStyle = COLORS.PORTAL;
        ctx.fillRect(T*3, 0, T, T);

        // [4] GRASS (City)
        ctx.fillStyle = '#34a853';
        ctx.fillRect(T*4, 0, T, T);
        ctx.fillStyle = '#2c8c47'; // Darker flecks
        for(let i=0; i<10; i++) ctx.fillRect(T*4 + Math.random()*T, Math.random()*T, 2, 2);

        // [5] TREE (City Wall)
        ctx.fillStyle = '#8b4513'; // Trunk
        ctx.fillRect(T*5, 0, T, T);
        ctx.fillStyle = '#228B22'; // Leaves
        ctx.fillRect(T*5, 0, T, T/2);

        // [6] SHOP (City)
        ctx.fillStyle = '#a0522d'; // Brown wall
        ctx.fillRect(T*6, 0, T, T);
        ctx.fillStyle = '#000'; // Door
        ctx.fillRect(T*6 + T/2 - 5, T - 12, 10, 12);

        return canvas;
    }

    createPlayerSprite() {
        const canvas = document.createElement('canvas');
        canvas.width = 32 * 4; // 4 directions
        canvas.height = 32 * 4; // 4 frames (idle, walk1, walk2, attack)
        const ctx = canvas.getContext('2d');
        
        const body = '#4a90e2';
        const head = '#9ac1e9';
        
        // Simple sprite (TODO: expand with animations)
        // Frame 0: Idle/Walk1
        // Frame 1: Walk2
        
        // Dir 0: Down
        ctx.fillStyle = body;
        ctx.fillRect(6, 16, 20, 14); // Body
        ctx.fillStyle = head;
        ctx.fillRect(12, 8, 8, 8); // Head
        
        // Dir 1: Up
        ctx.fillStyle = body;
        ctx.fillRect(32+6, 16, 20, 14);
        ctx.fillStyle = head;
        ctx.fillRect(32+12, 8, 8, 8);
        
        // Dir 2: Left
        ctx.fillStyle = body;
        ctx.fillRect(64+8, 16, 16, 14);
        ctx.fillStyle = head;
        ctx.fillRect(64+10, 8, 8, 8);

        // Dir 3: Right
        ctx.fillStyle = body;
        ctx.fillRect(96+8, 16, 16, 14);
        ctx.fillStyle = head;
        ctx.fillRect(96+14, 8, 8, 8);

        return canvas;
    }
    
    createSlimeSprite() {
        const canvas = document.createElement('canvas');
        canvas.width = 32 * 2; // 2 frames
        canvas.height = 32;
        const ctx = canvas.getContext('2d');
        
        // Frame 0: Compressed
        ctx.fillStyle = '#d0021b';
        ctx.beginPath();
        ctx.ellipse(16, 24, 10, 6, 0, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillStyle = '#000'; // Eyes
        ctx.fillRect(12, 22, 2, 2);
        ctx.fillRect(18, 22, 2, 2);
        
        // Frame 1: Normal
        ctx.fillStyle = '#d0021b';
        ctx.beginPath();
        ctx.ellipse(32+16, 20, 8, 10, 0, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillStyle = '#000'; // Eyes
        ctx.fillRect(32+12, 18, 2, 2);
        ctx.fillRect(32+18, 18, 2, 2);
        
        return canvas;
    }
    
    createNpcSprite() {
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext('2d');
        
        ctx.fillStyle = '#34a853'; // Green robe
        ctx.fillRect(6, 16, 20, 14);
        ctx.fillStyle = '#a8d5b5'; // Head
        ctx.fillRect(12, 8, 8, 8);
        
        return canvas;
    }
    
    createSwordSprite() {
        const canvas = document.createElement('canvas');
        canvas.width = 32 * 4; // 4 directions
        canvas.height = 32;
        const ctx = canvas.getContext('2d');
        
        const blade = '#c0c0c0';
        const hilt = '#8b4513';
        
        // Right
        ctx.fillStyle = hilt;
        ctx.fillRect(0, 14, 6, 4);
        ctx.fillStyle = blade;
        ctx.fillRect(6, 15, 20, 2);
        
        // Left
        ctx.fillStyle = hilt;
        ctx.fillRect(32+26, 14, 6, 4);
        ctx.fillStyle = blade;
        ctx.fillRect(32+6, 15, 20, 2);
        
        // Down
        ctx.fillStyle = hilt;
        ctx.fillRect(64+14, 0, 4, 6);
        ctx.fillStyle = blade;
        ctx.fillRect(64+15, 6, 2, 20);
        
        // Up
        ctx.fillStyle = hilt;
        ctx.fillRect(96+14, 26, 4, 6);
        ctx.fillStyle = blade;
        ctx.fillRect(96+15, 6, 2, 20);
        
        return canvas;
    }
}

// --- WORLD CLASS ---
class World {
    constructor(game) {
        this.game = game;
        this.tileMap = [];
        this.width = 0;
        this.height = 0;
        this.tileSheet = game.assetManager.getAsset('tiles');
        
        // Define world maps
        // 0=Floor, 1=Wall, 2=PortalD, 3=PortalC, 4=Grass, 5=Tree, 6=Shop
        this.tileMaps = {
            'city': {
                spawn: {x: 10, y: 10},
                map: [
                    [5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,6,6,6,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,6,6,6,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,2],
                    [5,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,5],
                    [5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5],
                ]
            },
            'dungeon': {
                spawn: {x: 2, y: 2},
                map: [
                    [1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
                    [1,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,1],
                    [3,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,1],
                    [1.0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,1],
                    [1.0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,1],
                    [1,0,0,1,1,1,1,1,0,0,0,0,0,0,0,0,0,0,0,1],
                    [1,0,0,0,0,0,0,0,0,0,0,0,1,1,1,1,1,0,0,1],
                    [1,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,1],
                    [1,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,1],
                    [1,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,1],
                    [1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1],
                    [1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
                ]
            }
        };
        
        this.portalData = {
            [TILES.PORTAL_DUNGEON]: { targetZone: 'dungeon', targetX: 2, targetY: 2 },
            [TILES.PORTAL_CITY]: { targetZone: 'city', targetX: 18, targetY: 9 },
        };
    }
    
    loadZone(zoneName) {
        this.game.entities = []; // Clear existing entities
        this.game.pickups = [];
        
        const zoneData = this.tileMaps[zoneName];
        if (!zoneData) {
            console.error(`No zone data found for ${zoneName}`);
            return;
        }
        
        this.tileMap = zoneData.map;
        this.height = this.tileMap.length;
        this.width = this.tileMap[0].length;
        
        // Spawn NPCs
        if (zoneName === 'city') {
            this.game.entities.push(new NPC(3*TILE_SIZE, 5*TILE_SIZE, 'Shopkeeper', this.game));
        }
        
        // Spawn Enemies
        if (zoneName === 'dungeon') {
            this.spawnEnemies();
        }
    }
    
    spawnEnemies() {
        // Find valid floor tiles to spawn
        for(let y = 0; y < this.height; y++) {
            for(let x = 0; x < this.width; x++) {
                if (this.tileMap[y][x] === TILES.FLOOR && Math.random() < 0.1) {
                    this.game.entities.push(new Slime(x*TILE_SIZE, y*TILE_SIZE, 1, this.game));
                }
            }
        }
    }
    
    getSpawnPoint(zoneName) {
        return this.tileMaps[zoneName].spawn;
    }

    getTile(x, y) {
        if (x < 0 || x >= this.width || y < 0 || y >= this.height) {
            return TILES.WALL; // Out of bounds is solid
        }
        return this.tileMap[y][x];
    }
    
    getTileAt(pixelX, pixelY) {
        const x = Math.floor(pixelX / TILE_SIZE);
        const y = Math.floor(pixelY / TILE_SIZE);
        const type = this.getTile(x, y);
        const portalInfo = this.portalData[type];
        return {
            x, y, type,
            isSolid: type === TILES.WALL || type === TILES.TREE || type === TILES.SHOP,
            ...portalInfo
        };
    }
    
    getEntitiesByType(type) {
        return this.game.entities.filter(e => e instanceof type);
    }
    
    draw(ctx, camera) {
        const startCol = Math.floor(camera.x / TILE_SIZE);
        const endCol = Math.min(startCol + (camera.width / TILE_SIZE) + 1, this.width);
        const startRow = Math.floor(camera.y / TILE_SIZE);
        const endRow = Math.min(startRow + (camera.height / TILE_SIZE) + 1, this.height);
        
        if (!this.tileSheet) return; // Wait for assets
        
        for(let y = startRow; y < endRow; y++) {
            for(let x = startCol; x < endCol; x++) {
                const tile = this.getTile(x, y);
                const sx = tile * TILE_SIZE; // Source X on tilesheet
                ctx.drawImage(
                    this.tileSheet,
                    sx, 0, TILE_SIZE, TILE_SIZE,
                    x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE
                );
            }
        }
    }
}

// --- ENTITY BASE CLASS ---
class Entity {
    constructor(x, y, width, height, game) {
        this.game = game;
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
        this.isDead = false;
        
        this.dx = 0; // Velocity
        this.dy = 0;
        
        this.state = 'idle';
        this.animTimer = 0;
        this.animFrame = 0;
    }
    
    update(deltaTime, world) {
        // Implement in subclass
    }
    
    draw(ctx) {
        // Implement in subclass
    }
    
    // Simple AABB collision check
    checkCollision(world, dx, dy) {
        let T = TILE_SIZE;
        // Check 4 corners
        let corners = [
            {x: this.x + dx, y: this.y + dy}, // Top-left
            {x: this.x + this.width + dx, y: this.y + dy}, // Top-right
            {x: this.x + dx, y: this.y + this.height + dy}, // Bottom-left
            {x: this.x + this.width + dx, y: this.y + this.height + dy} // Bottom-right
        ];

        let collision = false;
        for (let corner of corners) {
             if (world.getTileAt(corner.x, corner.y).isSolid) {
                collision = true;
                break;
            }
        }
        return collision;
    }
}

// --- PLAYER CLASS ---
class Player extends Entity {
    constructor(x, y, game) {
        super(x, y, 20, 20, game); // Smaller collision box
        this.spriteSheet = game.assetManager.getAsset('player');
        this.swordSheet = game.assetManager.getAsset('sword');
        this.spriteOffset = {x: -6, y: -12}; // Center sprite
        
        this.speed = 120; // Pixels per second
        this.hp = 50;
        this.maxHp = 50;
        this.mp = 10;
        this.maxMp = 10;
        this.xp = 0;
        this.level = 1;
        this.gold = 0;
        this.potions = 0;
        this.baseAttack = 5;
        this.attackUpgrades = 0;
        this.nextLevelXp = 100;
        
        this.attackTimer = 0;
        this.attackDuration = 0.3; // seconds
        this.attackCooldown = 0.5;
        this.attackCooldownTimer = 0;
        
        this.lastDirection = 0; // 0=d, 1=u, 2=l, 3=r
        this.isInvincible = false;
        this.invincibleTimer = 0;
        this.invincibleDuration = 1.0; // second
        
        this.currentZone = 'city'; // For saving/loading
    }

    // Get state for saving
    getState() {
        return {
            x: this.x,
            y: this.y,
            hp: this.hp,
            maxHp: this.maxHp,
            mp: this.mp,
            maxMp: this.maxMp,
            xp: this.xp,
            level: this.level,
            gold: this.gold,
            potions: this.potions,
            baseAttack: this.baseAttack,
            attackUpgrades: this.attackUpgrades,
            nextLevelXp: this.nextLevelXp,
            currentZone: this.currentZone,
        };
    }

    // Set state from loaded data
    setState(state) {
        Object.assign(this, state);
    }

    update(deltaTime, world) {
        // --- TIMERS ---
        if (this.attackCooldownTimer > 0) this.attackCooldownTimer -= deltaTime;
        if (this.invincibleTimer > 0) this.invincibleTimer -= deltaTime;
        if (this.invincibleTimer <= 0) this.isInvincible = false;

        // --- STATE MACHINE ---
        const keys = this.game.keysPressed;
        this.dx = 0;
        this.dy = 0;
        
        if (this.state === 'attacking') {
            this.attackTimer -= deltaTime;
            if (this.attackTimer <= 0) {
                this.state = 'idle';
            }
            // No movement while attacking
            
        } else {
            // Handle movement
            if (keys['ArrowUp']) this.dy = -this.speed * deltaTime;
            else if (keys['ArrowDown']) this.dy = this.speed * deltaTime;
            
            if (keys['ArrowLeft']) this.dx = -this.speed * deltaTime;
            else if (keys['ArrowRight']) this.dx = this.speed * deltaTime;
            
            if (this.dx !== 0 || this.dy !== 0) {
                this.state = 'walking';
                if (keys['ArrowRight']) this.lastDirection = 3;
                else if (keys['ArrowLeft']) this.lastDirection = 2;
                else if (keys['ArrowUp']) this.lastDirection = 1;
                else if (keys['ArrowDown']) this.lastDirection = 0;
            } else {
                this.state = 'idle';
            }

            // --- MOVEMENT & COLLISION ---
            if (this.dx !== 0 && !this.checkCollision(world, this.dx, 0)) {
                this.x += this.dx;
            }
            if (this.dy !== 0 && !this.checkCollision(world, 0, this.dy)) {
                this.y += this.dy;
            }
        }
    }

    draw(ctx) {
        if (this.isInvincible && Math.floor(this.invincibleTimer * 10) % 2 === 0) {
            ctx.globalAlpha = 0.5;
        }
        
        const sx = this.lastDirection * TILE_SIZE;
        const sy = 0; // TODO: Add walking animation frames
        
        ctx.drawImage(
            this.spriteSheet,
            sx, sy, TILE_SIZE, TILE_SIZE,
            this.x + this.spriteOffset.x, this.y + this.spriteOffset.y, TILE_SIZE, TILE_SIZE
        );
        
        ctx.globalAlpha = 1.0;

        if (this.state === 'attacking') this.drawSword(ctx);
    }

    drawSword(ctx) {
        const sx = this.lastDirection * TILE_SIZE;
        let sw_x = this.x + this.spriteOffset.x;
        let sw_y = this.y + this.spriteOffset.y;
        
        if (this.lastDirection === 3) sw_x += 16; // Right
        if (this.lastDirection === 2) sw_x -= 16; // Left
        if (this.lastDirection === 1) sw_y -= 16; // Up
        if (this.lastDirection === 0) sw_y += 16; // Down
        
        ctx.drawImage(
            this.swordSheet,
            sx, 0, TILE_SIZE, TILE_SIZE,
            sw_x, sw_y, TILE_SIZE, TILE_SIZE
        );
    }

    attack() {
        if (this.attackCooldownTimer > 0 || this.state === 'attacking') return;
        
        this.state = 'attacking';
        this.attackTimer = this.attackDuration;
        this.attackCooldownTimer = this.attackCooldown;
        
        const attackBox = this.getAttackBox();
        
        this.game.entities.forEach(enemy => {
            if (enemy instanceof Slime && rectIntersect(attackBox, enemy)) {
                let damage = Math.floor((this.baseAttack + this.attackUpgrades) * (Math.random() * 0.4 + 0.8));
                enemy.takeDamage(damage, this.lastDirection);
            }
        });
    }

    getAttackBox() {
        let attackBox = { x: this.x, y: this.y, width: this.width, height: this.height };
        const attackRange = 20;
        
        switch(this.lastDirection) {
            case 3: attackBox.x += this.width; attackBox.width = attackRange; break; // Right
            case 2: attackBox.x -= attackRange; attackBox.width = attackRange; break; // Left
            case 1: attackBox.y -= attackRange; attackBox.height = attackRange; break; // Up
            case 0: attackBox.y += this.height; attackBox.height = attackRange; break; // Down
        }
        return attackBox;
    }

    takeDamage(amount) {
        if (this.isInvincible) return;
        this.hp -= amount;
        this.game.logMessage(`You took ${amount} damage!`, 'text-red-400');
        
        this.isInvincible = true;
        this.invincibleTimer = this.invincibleDuration;

        if (this.hp <= 0) {
            this.hp = 0;
            this.isDead = true;
            this.game.playerDie();
        }
        this.game.updateUI();
    }

    addXP(amount) {
        this.xp += amount;
        this.game.logMessage(`You gained ${amount} XP!`);
        if (this.xp >= this.nextLevelXp) {
            this.levelUp();
        }
        this.game.updateUI();
    }

    levelUp() {
        this.level++;
        this.xp = this.xp - this.nextLevelXp;
        this.nextLevelXp = Math.floor(this.nextLevelXp * 1.5);
        this.maxHp += 10;
        this.hp = this.maxHp;
        this.maxMp += 2;
        this.mp = this.maxMp;
        this.baseAttack += 2;
        this.game.logMessage(`LEVEL UP! You are now Level ${this.level}!`, 'text-yellow-300');
        this.game.logMessage(`HP/MP restored. Max HP +10. Attack +2.`);
    }

    usePotion() {
        if (this.potions > 0) {
            if (this.hp === this.maxHp) {
                this.game.logMessage("Your HP is already full.", 'text-gray-400');
                return;
            }
            this.potions--;
            const healAmount = Math.floor(this.maxHp * 0.4);
            this.hp = Math.min(this.maxHp, this.hp + healAmount);
            this.game.logMessage(`You used a potion and healed ${healAmount} HP.`, 'text-green-300');
            this.game.updateUI();
        } else {
            this.game.logMessage("You have no potions!", 'text-red-400');
        }
    }
}

// --- ENEMY CLASS ---
class Slime extends Entity {
    constructor(x, y, level, game) {
        super(x, y, 20, 15, game);
        this.spriteSheet = game.assetManager.getAsset('slime');
        this.spriteOffset = {x: -6, y: -10};
        
        this.spawnPoint = {x, y};
        this.speed = 40 + level * 5;
        this.hp = Math.floor(10 + level * 5);
        this.maxHp = this.hp;
        this.attack = Math.floor(2 + level * 2);
        this.xp = 10 * level;
        this.gold = 5 * level;
        this.agroRange = 200;
        this.attackRange = 25;
        this.attackCooldown = 1.5;
        this.attackTimer = 0;
        
        this.state = 'idle';
        this.knockbackSpeed = 150;
        this.knockbackTimer = 0;
        this.hitTimer = 0;
    }
    
    update(deltaTime, world) {
        const player = this.game.player;
        const dx = player.x - this.x;
        const dy = player.y - this.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        
        // Timers
        if (this.attackTimer > 0) this.attackTimer -= deltaTime;
        if (this.hitTimer > 0) this.hitTimer -= deltaTime;
        
        // --- STATE MACHINE ---
        switch (this.state) {
            case 'idle':
                // Animate
                this.animTimer += deltaTime;
                this.animFrame = Math.floor(this.animTimer * 2) % 2;
                
                // Move back to spawn if far away
                const dxSpawn = this.spawnPoint.x - this.x;
                const dySpawn = this.spawnPoint.y - this.y;
                const distSpawn = Math.sqrt(dxSpawn*dxSpawn + dySpawn*dySpawn);
                
                if (distSpawn > 10) {
                    this.x += (dxSpawn / distSpawn) * this.speed * deltaTime * 0.5;
                    this.y += (dySpawn / distSpawn) * this.speed * deltaTime * 0.5;
                }
                
                // Check for player
                if (distance < this.agroRange) {
                    this.state = 'chasing';
                    this.game.logMessage("A slime spots you!", 'text-gray-400');
                }
                break;
                
            case 'chasing':
                // Animate
                this.animTimer += deltaTime;
                this.animFrame = Math.floor(this.animTimer * 4) % 2;
                
                // Move towards player
                this.x += (dx / distance) * this.speed * deltaTime;
                this.y += (dy / distance) * this.speed * deltaTime;
                
                // Check for attack range
                if (distance < this.attackRange && this.attackTimer <= 0) {
                    this.state = 'attacking';
                    player.takeDamage(this.attack);
                    this.attackTimer = this.attackCooldown;
                }
                // Check for losing agro
                if (distance > this.agroRange * 1.5) {
                    this.state = 'idle';
                }
                break;
                
            case 'attacking':
                // Simple state, just wait for attack timer
                if (this.attackTimer <= 0) {
                    this.state = 'chasing';
                }
                break;
                
            case 'hit':
                this.x += this.dx * this.knockbackSpeed * deltaTime;
                this.y += this.dy * this.knockbackSpeed * deltaTime;
                this.knockbackTimer -= deltaTime;
                if (this.knockbackTimer <= 0) {
                    this.state = 'chasing';
                }
                break;
        }
    }
    
    draw(ctx) {
        const sx = this.animFrame * TILE_SIZE;
        
        if (this.hitTimer > 0 && Math.floor(this.hitTimer * 10) % 2 === 0) {
            ctx.globalAlpha = 0.5;
        }
        
        ctx.drawImage(
            this.spriteSheet,
            sx, 0, TILE_SIZE, TILE_SIZE,
            this.x + this.spriteOffset.x, this.y + this.spriteOffset.y, TILE_SIZE, TILE_SIZE
        );
        
        ctx.globalAlpha = 1.0;
    }
    
    takeDamage(amount, direction) {
        if (this.isDead || this.state === 'hit') return;
        
        this.hp -= amount;
        this.hitTimer = 0.5;
        this.game.logMessage(`You hit slime for ${amount} damage.`);
        
        // Knockback
        this.state = 'hit';
        this.knockbackTimer = 0.2;
        if (direction === 3) { this.dx = 1; this.dy = 0; } // Right
        else if (direction === 2) { this.dx = -1; this.dy = 0; } // Left
        else if (direction === 1) { this.dx = 0; this.dy = -1; } // Up
        else { this.dx = 0; this.dy = 1; } // Down
        
        if (this.hp <= 0) {
            this.die();
        }
    }
    
    die() {
        this.isDead = true;
        this.game.logMessage(`You defeated a slime!`);
        this.game.player.addXP(this.xp);
        this.game.updateQuest('kill', 'slime'); // Update quest
        this.spawnPickup();
    }
    
    spawnPickup() {
        let pickupType = (Math.random() < 0.2) ? 'potion' : 'gold';
        this.game.pickups.push(new Pickup(this.x, this.y, pickupType, this.gold, this.game));
    }
}

// --- NPC CLASS ---
class NPC extends Entity {
    constructor(x, y, name, game) {
        super(x, y, 20, 20, game);
        this.name = name;
        this.spriteSheet = game.assetManager.getAsset('npc');
        this.spriteOffset = {x: -6, y: -12};
    }
    
    update(deltaTime, world) {
        // NPCs are static for now
    }
    
    draw(ctx) {
        ctx.drawImage(
            this.spriteSheet,
            0, 0, TILE_SIZE, TILE_SIZE,
            this.x + this.spriteOffset.x, this.y + this.spriteOffset.y, TILE_SIZE, TILE_SIZE
        );
    }
}

// --- PICKUP CLASS ---
class Pickup extends Entity {
    constructor(x, y, type, amount, game) {
        super(x, y, 10, 10, game);
        this.type = type; // 'gold' or 'potion'
        this.amount = amount;
        this.isPickedUp = false;
    }
    
    update(deltaTime, world) {
        // Can make them bob or flash
    }
    
    draw(ctx) {
        ctx.fillStyle = (this.type === 'gold') ? COLORS.GOLD : COLORS.POTION;
        ctx.beginPath();
        ctx.arc(this.x + this.width/2, this.y + this.height/2, this.width/2, 0, 2 * Math.PI);
        ctx.fill();
    }
    
    collect(player) {
        if (this.isPickedUp) return;
        this.isPickedUp = true;
        
        if (this.type === 'gold') {
            const goldAmount = Math.floor(this.amount * (Math.random() * 0.5 + 0.75));
            player.gold += goldAmount;
            this.game.logMessage(`Picked up ${goldAmount} gold!`, 'text-yellow-300');
        } else if (this.type === 'potion') {
            player.potions++;
            this.game.logMessage(`Picked up a potion!`, 'text-red-300');
        }
        this.game.updateUI();
    }
}

// --- MINIMAP CLASS ---
class Minimap {
    constructor(game, x, y, width, height) {
        this.game = game;
        this.x = x; // Screen x
        this.y = y; // Screen y
        this.width = width;
        this.height = height;
    }
    
    draw(ctx) {
        const world = this.game.world;
        if (world.width === 0) return; // Not loaded
        
        // Scale factors
        const scaleX = this.width / (world.width * TILE_SIZE);
        const scaleY = this.height / (world.height * TILE_SIZE);
        
        // Draw background
        ctx.fillStyle = COLORS.MINIMAP_BG;
        ctx.fillRect(this.x, this.y, this.width, this.height);
        
        // Draw Walls
        ctx.fillStyle = COLORS.MINIMAP_WALL;
        for(let y=0; y < world.height; y++) {
            for(let x=0; x < world.width; x++) {
                if (world.getTile(x, y) === TILES.WALL || world.getTile(x, y) === TILES.TREE) {
                    ctx.fillRect(this.x + (x*TILE_SIZE*scaleX), this.y + (y*TILE_SIZE*scaleY), 2, 2);
                }
            }
        }
        
        // Draw Player
        ctx.fillStyle = COLORS.MINIMAP_PLAYER;
        const playerX = this.x + this.game.player.x * scaleX;
        const playerY = this.y + this.game.player.y * scaleY;
        ctx.fillRect(playerX - 1, playerY - 1, 3, 3); // Center dot
        
        // Draw Enemies
        ctx.fillStyle = COLORS.MINIMAP_ENEMY;
        this.game.entities.forEach(e => {
            if (e instanceof Slime) {
                const enemyX = this.x + e.x * scaleX;
                const enemyY = this.y + e.y * scaleY;
                ctx.fillRect(enemyX, enemyY, 2, 2);
            }
        });
        
        // Draw NPCs
        ctx.fillStyle = COLORS.MINIMAP_NPC;
        this.game.entities.forEach(e => {
            if (e instanceof NPC) {
                const npcX = this.x + e.x * scaleX;
                const npcY = this.y + e.y * scaleY;
                ctx.fillRect(npcX, npcY, 2, 2);
            }
        });
    }
}


// --- UTILITY ---
function rectIntersect(rect1, rect2) {
    return rect1.x < rect2.x + rect2.width &&
           rect1.x + rect1.width > rect2.x &&
           rect1.y < rect2.y + rect2.height &&
           rect1.y + rect1.height > rect2.y;
}

