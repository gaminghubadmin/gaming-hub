/**
 * Game-Specific Multiplayer Validation Rules
 * 
 * Server-side validation for each game type to ensure
 * fair play and prevent cheating.
 * 
 * Games: Chess, Ludo, Snake & Ladder, Bubble Shooter,
 *        Fruit Ninja, Snake vs Worms, Table Tennis, Carrom, Snooker
 */

import type { JsonObject } from "@gaming-hub/shared";

export interface ValidationResult {
  valid: boolean;
  reason?: string;
  penalty?: string;
}

export interface GameValidator {
  validateAction(state: JsonObject, action: JsonObject, playerId: string, timestamp: number): ValidationResult;
  validateGameState(state: JsonObject): ValidationResult;
  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult;
}

export class ChessValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const chessState = state as any;

    if (action.type === "move") {
      if (chessState.timeControl && chessState.timeControl.baseSeconds > 0) {
        const currentTime = chessState.clocks?.[chessState.turn];
        if (currentTime !== undefined && currentTime <= 0) {
          return {
            valid: false,
            reason: "Player has no time remaining",
            penalty: "timeout",
          };
        }
      }

      if (!this.validateMoveLegality(chessState, action).valid) {
        return {
          valid: false,
          reason: "Illegal move",
          penalty: "illegal_move",
        };
      }
    }

    if (action.type === "clock_sync") {
      const serverTime = Date.now();
      const clientTime = action.timestamp as number;
      const drift = Math.abs(serverTime - clientTime);

      if (drift > 5000) {
        console.warn(`[ChessValidator] Large clock drift detected: ${drift}ms for player ${playerId}`);
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    const chessState = state as any;

    if (chessState.fen && !this.isValidFen(chessState.fen)) {
      return {
        valid: false,
        reason: "Invalid FEN string",
      };
    }

    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    const move = action as any;
    if (!move.from || !move.to) {
      return { valid: false, reason: "Missing move coordinates" };
    }

    return { valid: true };
  }

  private isValidFen(fen: string): boolean {
    const fenPattern = /^([rnbqkpRNBQKP1-8]+\/){7}[rnbqkpRNBQKP1-8]+\s[wb]\s[KQkq-]+\s([a-h][36]|-)(\s\d+\s\d+)?$/;
    return fenPattern.test(fen.trim());
  }
}

export class LudoValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const ludoState = state as any;

    if (action.type === "roll_dice" || action.type === "roll") {
      const val = action.value;
      if (val !== undefined && (typeof val !== "number" || !Number.isFinite(val) || val < 1 || val > 6)) {
        return {
          valid: false,
          reason: "Invalid dice value (must be 1-6)",
          penalty: "invalid_action",
        };
      }

      if (ludoState.diceRolled) {
        return {
          valid: false,
          reason: "Dice already rolled this turn",
          penalty: "duplicate_action",
        };
      }

      if (ludoState.currentPlayer && ludoState.currentPlayer !== playerId) {
        return {
          valid: false,
          reason: "Not your turn",
          penalty: "wrong_turn",
        };
      }
    }

    if (action.type === "move_token" || action.type === "move") {
      if (ludoState.diceRolled === false) {
        return {
          valid: false,
          reason: "Must roll dice first",
          penalty: "invalid_action",
        };
      }

      const diceValue = ludoState.lastDiceValue as number;
      const tokenPosition = this.getTokenPosition(ludoState, action);
      const validMoves = this.calculateValidMoves(ludoState, playerId, diceValue);

      if (!this.isTokenMoveValid(tokenPosition, action, validMoves)) {
        return {
          valid: false,
          reason: "Invalid token move",
          penalty: "invalid_move",
        };
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }

  private getTokenPosition(state: any, action: any): number {
    return state.playerTokens?.[action.token] ?? -1;
  }

  private calculateValidMoves(state: any, playerId: string, dice: number): number[] {
    return [dice];
  }

  private isTokenMoveValid(position: number, action: any, validMoves: number[]): boolean {
    return validMoves.length > 0;
  }
}

export class SnakeLadderValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const snakeLadderState = state as any;

    if (action.type === "roll_dice" || action.type === "roll") {
      const val = action.value as number;
      if (val !== undefined && (typeof val !== "number" || !Number.isFinite(val) || val < 1 || val > 6)) {
        return {
          valid: false,
          reason: "Invalid dice roll (must be 1-6)",
          penalty: "invalid_action",
        };
      }

      if (snakeLadderState.diceRolled || snakeLadderState.phase === "finished") {
        return {
          valid: false,
          reason: snakeLadderState.phase === "finished" ? "Match already finished" : "Dice already rolled",
          penalty: "duplicate_action",
        };
      }

      if (snakeLadderState.currentPlayer && snakeLadderState.currentPlayer !== playerId) {
        return {
          valid: false,
          reason: "Not your turn",
          penalty: "wrong_turn",
        };
      }
      if (typeof snakeLadderState.currentSeat === "number" && Array.isArray(snakeLadderState.players)) {
        const acting = snakeLadderState.players.find((p: any) => p?.userId === playerId || p?.id === playerId);
        if (acting && acting.seat !== snakeLadderState.currentSeat) {
          return {
            valid: false,
            reason: "Not your turn",
            penalty: "wrong_turn",
          };
        }
      }
    }

    if (action.type === "move") {
      const diceValue = snakeLadderState.lastDiceValue as number;
      const currentPosition = snakeLadderState.positions?.[playerId] as number;
      const expectedPosition = currentPosition + diceValue;

      if (!this.validatePositionSnakesLadders(expectedPosition, snakeLadderState)) {
        return {
          valid: false,
          reason: "Invalid move considering snakes/ladders",
          penalty: "invalid_move",
        };
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }

  private validatePositionSnakesLadders(position: number, state: any): boolean {
    return position >= 0 && position <= 100;
  }
}

export class BubbleShooterValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const bubbleState = state as any;

    if (action.type === "shoot") {
      const angle = action.angle as number;
      if (angle !== undefined) {
        const validRadians = Number.isFinite(angle) && angle > -Math.PI && angle < 0 && Math.sin(angle) < -0.01;
        const validLegacyDegrees = Number.isFinite(angle) && angle >= 0 && angle <= 180;
        if (!validRadians && !validLegacyDegrees) {
          return {
            valid: false,
            reason: "Invalid shot angle (must aim upward in radians or 0-180 degrees)",
            penalty: "physics_manipulation",
          };
        }
      }

      if (!this.validateShootAction(bubbleState, action, timestamp)) {
        return {
          valid: false,
          reason: "Invalid shoot action",
          penalty: "invalid_action",
        };
      }

      const scoreChange = action.scoreChange as number;
      if (scoreChange && !this.validateScoreChange(bubbleState, scoreChange)) {
        return {
          valid: false,
          reason: "Invalid score change",
          penalty: "score_manipulation",
        };
      }
    }

    if (action.type === "combo") {
      const comboMultiplier = action.multiplier as number;
      if (comboMultiplier > 10) {
        return {
          valid: false,
          reason: "Invalid combo multiplier",
          penalty: "score_manipulation",
        };
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }

  private validateShootAction(state: any, action: any, timestamp: number): boolean {
    const lastShoot = state.lastShootTimestamp as number;
    if (lastShoot && timestamp - lastShoot < 50) {
      return false;
    }
    return true;
  }

  private validateScoreChange(state: any, scoreChange: number): boolean {
    const maxReasonableScore = 10000;
    return scoreChange >= 0 && scoreChange <= maxReasonableScore;
  }
}

export class FruitNinjaValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const fruitState = state as any;
    const type = action.type as string | undefined;

    if (type === "slice-fruit" || type === "miss-fruit" || type === "bomb-hit") {
      return {
        valid: false,
        reason: "Client outcomes are not accepted; send blade input",
        penalty: "score_manipulation",
      };
    }

    if (type === "slice-begin" || type === "slice-move" || type === "slice-end") {
      const x = action.x as number;
      const y = action.y as number;
      const t = action.time as number;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) {
        return {
          valid: false,
          reason: "Malformed slice coordinates or timestamp",
          penalty: "invalid_action",
        };
      }
      if (Math.abs(x) > 1600 || Math.abs(y) > 1000) {
        return {
          valid: false,
          reason: "Slice coordinates out of bounds",
          penalty: "physics_manipulation",
        };
      }
      return { valid: true };
    }

    if (type === "slice") {
      const coordinates = (action.coordinates as any[]) || [];
      if (!coordinates || coordinates.length === 0) {
        return {
          valid: false,
          reason: "Missing slice coordinates",
          penalty: "invalid_action",
        };
      }

      const fruitsSliced = (action.fruits as any[]) || [];
      const comboTimeWindow = 2;
      const recentSlices = fruitsSliced.filter((f: any) => timestamp - f.timestamp <= comboTimeWindow * 1000);

      if (recentSlices.length > 5) {
        const comboMultiplier = action.comboMultiplier as number;
        if (comboMultiplier && comboMultiplier !== this.calculateComboMultiplier(recentSlices.length)) {
          return {
            valid: false,
            reason: "Invalid combo multiplier",
            penalty: "score_manipulation",
          };
        }
      }
    }

    if (type === "score_update") {
      const currentScore = fruitState.scores?.[playerId] as number;
      const reportedScore = action.score as number;
      const scoreDiff = reportedScore - currentScore;

      if (scoreDiff > 1000) {
        return {
          valid: false,
          reason: "Unreasonable score increase",
          penalty: "score_manipulation",
        };
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }

  private calculateComboMultiplier(comboCount: number): number {
    return Math.min(10, Math.floor(comboCount / 3) + 1);
  }
}

export class SnakeVsWormsValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const snakeState = state as any;

    if (action.type === "direction" || action.type === "turn") {
      const angle = action.angle as number;
      if (angle !== undefined && (typeof angle !== "number" || !Number.isFinite(angle) || angle < -Math.PI * 4 || angle > Math.PI * 4)) {
        return {
          valid: false,
          reason: "Invalid direction angle",
          penalty: "physics_manipulation",
        };
      }

      const direction = action.direction as string | undefined;
      if (direction !== undefined) {
        if (!["up", "down", "left", "right"].includes(direction)) {
          return {
            valid: false,
            reason: "Invalid direction",
            penalty: "physics_manipulation",
          };
        }
        if (Array.isArray(snakeState?.players)) {
          const player = snakeState.players.find(
            (p: any) => p?.playerId === playerId || p?.userId === playerId,
          );
          if (player) {
            if (player.status === "eliminated") {
              return {
                valid: false,
                reason: "Player is eliminated",
                penalty: "invalid_action",
              };
            }
            const opposite: Record<string, string> = {
              up: "down",
              down: "up",
              left: "right",
              right: "left",
            };
            if (opposite[player.direction] === direction) {
              return {
                valid: false,
                reason: "180 degree reversal not allowed",
                penalty: "invalid_action",
              };
            }
          }
        }
      }
    }

    if (action.type === "boost-start" && Array.isArray(snakeState?.players)) {
      const player = snakeState.players.find(
        (p: any) => p?.playerId === playerId || p?.userId === playerId,
      );
      if (player) {
        if (player.status === "eliminated") {
          return {
            valid: false,
            reason: "Player is eliminated",
            penalty: "invalid_action",
          };
        }
        if (typeof player.boostEnergy === "number" && player.boostEnergy <= 0) {
          return {
            valid: false,
            reason: "Boost energy is empty",
            penalty: "speed_hack",
          };
        }
      }
    }

    if (action.type === "move") {
      if (!this.validateMovementSpeed(snakeState, action, timestamp)) {
        return {
          valid: false,
          reason: "Movement speed hack detected",
          penalty: "speed_hack",
        };
      }

      if (!this.validateCollision(snakeState, action, playerId)) {
        return {
          valid: false,
          reason: "Invalid collision",
          penalty: "collision_manipulation",
        };
      }
    }

    if (action.type === "eat_food") {
      const foodPosition = action.foodPosition as any;
      const snakePosition = snakeState.positions?.[playerId] as any[];

      if (!this.isFoodReachable(snakePosition, foodPosition)) {
        return {
          valid: false,
          reason: "Food not reachable",
          penalty: "invalid_action",
        };
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }

  private validateMovementSpeed(state: any, action: any, timestamp: number): boolean {
    const lastMove = state.lastMoveTimestamp as number;
    if (lastMove) {
      const timeSinceLastMove = timestamp - lastMove;
      const minMoveInterval = 20;
      if (timeSinceLastMove < minMoveInterval) {
        return false;
      }
    }
    return true;
  }

  private validateCollision(state: any, action: any, playerId: string): boolean {
    return true;
  }

  private isFoodReachable(snakePosition: any[], foodPosition: any): boolean {
    if (!snakePosition || snakePosition.length === 0) return false;
    const head = snakePosition[0];
    const distance = Math.abs(head.x - foodPosition.x) + Math.abs(head.y - foodPosition.y);
    return distance <= 1;
  }
}

export class TableTennisValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const tableTennisState = state as any;

    if (action.type === "paddle-move" || action.type === "paddle") {
      const y = action.y as number;
      if (y !== undefined) {
        if (typeof y !== "number" || !Number.isFinite(y)) {
          return {
            valid: false,
            reason: "Paddle position is not finite",
            penalty: "physics_manipulation",
          };
        }
        const hasPixelSpace =
          typeof tableTennisState?.canvasHeight === "number" ||
          Array.isArray(tableTennisState?.players) ||
          tableTennisState?.paddles !== undefined;
        const maxPaddleY = hasPixelSpace
          ? (typeof tableTennisState?.canvasHeight === "number" ? tableTennisState.canvasHeight : 400) -
            (typeof tableTennisState?.paddleHeight === "number" ? tableTennisState.paddleHeight : 80)
          : 1;
        if (y < 0 || y > maxPaddleY) {
          return {
            valid: false,
            reason: `Paddle position out of bounds (0-${maxPaddleY})`,
            penalty: "physics_manipulation",
          };
        }
      }
    }

    if (action.type === "hit") {
      if (!this.validateBallPosition(tableTennisState, action)) {
        return {
          valid: false,
          reason: "Invalid ball position",
          penalty: "ball_manipulation",
        };
      }

      const paddleSpeed = action.paddleSpeed as number;
      if (paddleSpeed && paddleSpeed > 100) {
        return {
          valid: false,
          reason: "Impossible paddle speed",
          penalty: "speed_hack",
        };
      }
    }

    if (action.type === "serve") {
      if (tableTennisState.waitingForServe === false || tableTennisState.ball?.inPlay) {
        return {
          valid: false,
          reason: "Ball already in play",
          penalty: "invalid_serve",
        };
      }
      if (typeof tableTennisState.servingSeat === "number" && Array.isArray(tableTennisState.players)) {
        const actingPlayer = tableTennisState.players.find(
          (p: any) => p?.userId === playerId || p?.id === playerId,
        );
        if (actingPlayer && actingPlayer.seat !== tableTennisState.servingSeat) {
          return {
            valid: false,
            reason: "Not your serve",
            penalty: "invalid_serve",
          };
        }
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }

  private validateBallPosition(state: any, action: any): boolean {
    const ballPos = action.ballPosition as any;
    if (!ballPos) return false;
    return ballPos.x >= 0 && ballPos.x <= 1 && ballPos.y >= 0 && ballPos.y <= 1;
  }
}

export class CarromValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    const carromState = state as any;

    if (action.type === "strike") {
      const power = action.power as number;
      const maxPower = Array.isArray(carromState?.coins) ? 1 : 100;
      if (power !== undefined && (typeof power !== "number" || !Number.isFinite(power) || power < 0 || power > maxPower)) {
        return {
          valid: false,
          reason: `Invalid strike power (must be 0-${maxPower})`,
          penalty: "physics_manipulation",
        };
      }

      const angle = action.angle as number;
      if (angle !== undefined && (typeof angle !== "number" || !Number.isFinite(angle) || angle < -Math.PI * 2 || angle > 360)) {
        return {
          valid: false,
          reason: "Invalid strike angle",
          penalty: "physics_manipulation",
        };
      }
    }

    if (action.type === "place-striker") {
      const x = action.x as number;
      if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 600) {
        return {
          valid: false,
          reason: "Invalid striker position",
          penalty: "physics_manipulation",
        };
      }
    }

    if (action.type === "pocket") {
      const pieceId = action.pieceId as string;
      if (!this.validatePieceExists(carromState, pieceId)) {
        return {
          valid: false,
          reason: "Piece does not exist",
          penalty: "invalid_action",
        };
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }

  private validatePieceExists(state: any, pieceId: string): boolean {
    const pieces = state.pieces as any[];
    return pieces?.some((p) => p.id === pieceId) ?? false;
  }
}

export class SnookerValidator implements GameValidator {
  validateAction(
    state: JsonObject,
    action: JsonObject,
    playerId: string,
    timestamp: number
  ): ValidationResult {
    if (action.type === "strike" || action.type === "shot") {
      const power = (action.power as number) ?? (action.force as number);
      if (power !== undefined && (typeof power !== "number" || !Number.isFinite(power) || power < 0 || power > 100)) {
        return {
          valid: false,
          reason: "Invalid strike power (must be 0-100)",
          penalty: "physics_manipulation",
        };
      }

      const angle = action.angle as number;
      if (angle !== undefined && (typeof angle !== "number" || !Number.isFinite(angle) || angle < -Math.PI * 4 || angle > Math.PI * 4)) {
        return {
          valid: false,
          reason: "Invalid aim angle",
          penalty: "physics_manipulation",
        };
      }
    }

    if (action.type === "place-cue-ball" || action.type === "place_cue_ball" || action.type === "place_ball") {
      const x = action.x as number;
      const y = action.y as number;
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 960 || y < 0 || y > 480) {
        return {
          valid: false,
          reason: "Invalid cue ball coordinates",
          penalty: "invalid_action",
        };
      }
    }

    if (action.type === "nominate-color" || action.type === "select_color") {
      const color = action.color as string;
      const validColors = ["yellow", "green", "brown", "blue", "pink", "black"];
      if (!color || !validColors.includes(color.toLowerCase())) {
        return {
          valid: false,
          reason: "Invalid nominated color",
          penalty: "invalid_action",
        };
      }
    }

    return { valid: true };
  }

  validateGameState(state: JsonObject): ValidationResult {
    return { valid: true };
  }

  validateMoveLegality(state: JsonObject, action: JsonObject): ValidationResult {
    return { valid: true };
  }
}

export const GameValidators: Record<string, GameValidator> = {
  chess: new ChessValidator(),
  ludo: new LudoValidator(),
  "snake-ladder": new SnakeLadderValidator(),
  "bubble-shooter": new BubbleShooterValidator(),
  "fruit-ninja": new FruitNinjaValidator(),
  "snake-vs-worms": new SnakeVsWormsValidator(),
  "table-tennis": new TableTennisValidator(),
  carrom: new CarromValidator(),
  snooker: new SnookerValidator(),
};

export function getValidator(gameId: string): GameValidator | undefined {
  return GameValidators[gameId];
}
