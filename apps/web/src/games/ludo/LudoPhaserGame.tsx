import React, { useEffect, useRef, useState } from "react";
import Phaser from "phaser";
import { LudoScene } from "./phaser/scenes/LudoScene";

interface LudoPhaserGameProps {
  mode: "ai" | "pvp";
  players: number;
  online?: boolean;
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

export const LudoPhaserGame: React.FC<LudoPhaserGameProps> = ({
  mode,
  players,
  online = false,
  seat = null,
  names = [],
  onExit,
  onSceneReady,
  onGameOver,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<Phaser.Game | null>(null);

  // Lock initial canvas orientation per mounted session so viewport resizes or
  // device rotation never destroy active matches. Phaser.Scale.FIT handles scaling.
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

  const namesKey = React.useMemo(() => JSON.stringify(names), [names]);
  const propsRef = useRef({ mode, players, online, seat, names, onExit, onSceneReady, onGameOver });
  propsRef.current = { mode, players, online, seat, names, onExit, onSceneReady, onGameOver };

  // 1. Lifecycle effect: only instantiate or destroy Phaser when mode or online changes
  useEffect(() => {
    if (!containerRef.current) return;

    const portrait = detectPortrait();
    setMountedPortrait(portrait);
    const gameWidth = portrait ? 720 : 1360;
    const gameHeight = portrait ? 1080 : 800;

    const config: Phaser.Types.Core.GameConfig = {
      type: Phaser.AUTO,
      width: gameWidth,
      height: gameHeight,
      parent: containerRef.current,
      backgroundColor: "#070b14",
      scale: {
        mode: Phaser.Scale.FIT,
        autoCenter: Phaser.Scale.CENTER_BOTH,
      },
      scene: [LudoScene],
    };

    const game = new Phaser.Game(config);
    gameRef.current = game;

    game.registry.set("mode", propsRef.current.mode);
    game.registry.set("players", propsRef.current.players);
    game.registry.set("online", propsRef.current.online);
    game.registry.set("seat", propsRef.current.seat);
    game.registry.set("names", propsRef.current.names);
    game.registry.set("isPortrait", portrait);
    game.registry.set("onExit", () => propsRef.current.onExit?.());
    game.registry.set("onSceneReady", () => propsRef.current.onSceneReady?.());
    game.registry.set("onGameOver", (isOver: boolean) => propsRef.current.onGameOver?.(isOver));

    return () => {
      game.destroy(true);
      gameRef.current = null;
    };
  }, [mode, online]);

  // 2. Dynamic prop sync: updates Phaser registry and active scene without tearing down the game
  useEffect(() => {
    const game = gameRef.current;
    if (!game) return;

    game.registry.set("players", players);
    game.registry.set("seat", seat);
    game.registry.set("names", names);

    const scene = game.scene.getScene("LudoScene") as LudoScene | undefined;
    if (scene && scene.scene.isActive() && typeof scene.syncRoomProps === "function") {
      scene.syncRoomProps({ players, seat, names });
    }
  }, [players, seat, namesKey]);

  const landscapeMaxWidth = online
    ? "max-w-[min(100%,calc((100dvh-4.5rem)*1.7))]"
    : "max-w-[min(98vw,calc((100dvh-5rem)*1.7),1560px)]";

  return (
    <div
      className={`relative mx-auto w-full ${
        mountedPortrait
          ? "max-w-[min(98vw,520px)] aspect-[720/1080] max-h-[calc(100dvh-5.5rem)]"
          : `${landscapeMaxWidth} aspect-[1360/800] max-h-[calc(100dvh-4.5rem)]`
      } h-auto bg-[#070b14] rounded-2xl sm:rounded-3xl border border-slate-800/80 shadow-[0_20px_50px_rgba(0,0,0,0.8)] overflow-hidden flex justify-center items-center backdrop-blur-md`}
    >
      {/* Subtle ambient lighting flares behind the board */}
      <div className="absolute -top-32 -left-32 w-72 h-72 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-72 h-72 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
};

export default LudoPhaserGame;
