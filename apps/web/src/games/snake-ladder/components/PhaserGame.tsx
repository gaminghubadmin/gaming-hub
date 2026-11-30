import React, { useEffect, useRef, useState } from "react";
import Phaser from "phaser";
import BootScene from "../phaser/scenes/BootScene";
import PreloadScene from "../phaser/scenes/PreloadScene";
import SnakeLadderScene from "../phaser/scenes/SnakeLadderScene";

export interface PhaserGameProps {
  mode?: "ai" | "pvp";
  players?: number;
  seat?: number | null;
  names?: string[];
  onExit?: () => void;
  onSceneReady?: () => void;
  onGameOver?: (isOver: boolean) => void;
}

function detectPortrait(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerHeight > window.innerWidth || window.innerWidth < 800;
}

export default function PhaserGame({
  mode = "ai",
  players = 2,
  seat = null,
  names = [],
  onExit,
  onSceneReady,
  onGameOver,
}: PhaserGameProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<Phaser.Game | null>(null);

  // Lock the canvas orientation per mounted session so resizing the window or
  // briefly rotating a device never destroys an in-progress match. Phaser's
  // Scale.FIT automatically rescales the canvas to fit the viewport.
  const [mountedPortrait, setMountedPortrait] = useState<boolean>(detectPortrait);

  useEffect(() => {
    const handleResize = () => {
      if (gameRef.current) {
        gameRef.current.scale.refresh();
      }
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("orientationchange", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("orientationchange", handleResize);
    };
  }, []);

  // Stable serialized representation of names to prevent unnecessary syncs
  const serializedNames = React.useMemo(() => JSON.stringify(names), [names]);

  // Keep latest dynamic props in ref so game creation reads the freshest values on mount
  const propsRef = useRef({ mode, players, seat, names, onExit, onSceneReady, onGameOver });
  propsRef.current = { mode, players, seat, names, onExit, onSceneReady, onGameOver };

  // 1. Lifecycle effect: only instantiate or destroy Phaser when game mode changes
  useEffect(() => {
    if (!containerRef.current) return;

    const portrait = detectPortrait();
    setMountedPortrait(portrait);
    const gameWidth = portrait ? 720 : 1360;
    const gameHeight = portrait ? 1080 : 800;

    const config: Phaser.Types.Core.GameConfig = {
      type: Phaser.AUTO,
      parent: containerRef.current,
      width: gameWidth,
      height: gameHeight,
      backgroundColor: "#0b1120",
      scene: [BootScene, PreloadScene, SnakeLadderScene],
      scale: {
        mode: Phaser.Scale.FIT,
        autoCenter: Phaser.Scale.CENTER_BOTH,
      },
    };

    const game = new Phaser.Game(config);
    gameRef.current = game;

    game.registry.set("mode", propsRef.current.mode);
    game.registry.set("players", propsRef.current.players);
    game.registry.set("seat", propsRef.current.seat);
    game.registry.set("names", propsRef.current.names);
    game.registry.set("isPortrait", portrait);
    // Route owns confirmation and room cleanup; Phaser only requests exit.
    game.registry.set("onExit", () => propsRef.current.onExit?.());
    game.registry.set("onSceneReady", () => propsRef.current.onSceneReady?.());
    game.registry.set("onGameOver", (isOver: boolean) => propsRef.current.onGameOver?.(isOver));

    return () => {
      game.destroy(true);
      gameRef.current = null;
    };
  }, [mode]);

  // 2. Dynamic prop sync: updates Phaser registry and active scene without tearing down the game
  useEffect(() => {
    const game = gameRef.current;
    if (!game) return;

    game.registry.set("players", players);
    game.registry.set("seat", seat);
    game.registry.set("names", names);

    const scene = game.scene.getScene("SnakeLadderScene") as SnakeLadderScene | undefined;
    if (scene && scene.scene.isActive() && typeof scene.syncRoomProps === "function") {
      scene.syncRoomProps({ players, seat, names });
    }
  }, [players, seat, serializedNames]);

  const landscapeMaxWidth = mode === "pvp"
    ? "max-w-[min(100%,calc((100dvh-4.5rem)*1.7))]"
    : "max-w-[min(98vw,calc((100dvh-5rem)*1.7),1560px)]";

  return (
    <div
      className={`relative mx-auto w-full ${
        mountedPortrait
          ? "max-w-[min(98vw,520px)] aspect-[720/1080] max-h-[calc(100dvh-5.5rem)]"
          : `${landscapeMaxWidth} aspect-[1360/800] max-h-[calc(100dvh-4.5rem)]`
      } h-auto rounded-2xl overflow-hidden border border-slate-700/50 shadow-2xl flex justify-center items-center backdrop-blur-md`}
    >
      {/* Subtle ambient lighting flares behind the board */}
      <div className="absolute -top-32 -left-32 w-72 h-72 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-72 h-72 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
      <div
        ref={containerRef}
        className="w-full h-full flex items-center justify-center overflow-hidden"
      />
    </div>
  );
}
