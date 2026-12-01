import { useEffect, useState } from 'react';
import { useNavigate } from "react-router-dom";
import ChatBox from "../chat/chatBox";
import GameBox from '../game/GameBox';
import GameArea from '../game/GameArea';
import TournamentList from '../game/TournamentList';
import SettingsModal from './settingsModal';
import { useTournament } from '../../hooks/useTournament';
import { connectSocket } from "../../socket";
import { GameCardType, GameState } from '../share/sharedTypes';
import { useLanguage } from "../../language/LanguageContext.tsx";
import MatchHistory from '../matchHistory/MatchHistory.tsx';
import TournamentNotification from '../game/TournamentNotification.tsx';

import "../../style/homePage/homepage.css";
import "../../style/homePage/settings.css";
import { LanguageDropdown } from '../../language/LanguageMenu.tsx';

////////////
const DEV_MODE = false;
const DEV_USER: User = {
  id: 1,
  login: "dev-user",
  email: "dev@local",
  image: "/avatar.png",
  displayName: "Dev Mode",
  is2faEnabled: false,
  twofaPassed: true,
};
////////////

type AcceptedInvite = {
  playerId: number;
  expiresAt: number;
};

type User = {
  id: number;
  login: string;
  email?: string;
  image?: string;
  displayName?: string;
  is2faEnabled: boolean;
  twofaPassed: boolean;
} | null;


export default function HomePage() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User>(null);
  const [loading, setLoading] = useState(true);

  const tournament = useTournament(user?.id || 0, user?.displayName || user?.login || "");

  const [gameState, setGameState] = useState<GameState>(GameState.Idle);
  const [activeCard, setActiveCard] = useState<GameCardType | null>(null);
  const [invitePlayerId, setInvitePlayerId] = useState<number | undefined>(undefined);
  const [acceptedInvite, setAcceptedInvite] = useState<AcceptedInvite | null>(null);

  const [showSettings, setShowSettings] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [normalGameSessionId, setNormalGameSessionId] = useState<string | null>(null);

  const { translate, language, setLanguage } = useLanguage();
  const refreshUser = async () => {
    try {
      const res = await fetch('https://localhost:8443/auth/session', {
        credentials: "include",
      });
      if (!res.ok) return;
      const { user } = await res.json();
      const defaultAvatar = "/avatar.png";
      if (!user.image) user.image = defaultAvatar;
      setLanguage(user.preferredLanguage ?? "fr");
      setUser(user);
    } catch {
      // Handled: user state unchanged
    }
  };

  // BOOTSTRAP //
  useEffect(() => {
    (async () => {
      if (DEV_MODE) {
        setUser(DEV_USER);
        setLoading(false);
        return;
      }

      try {
        const res = await fetch('https://localhost:8443/auth/session', {
          credentials: 'include',
        });
        const defaultAvatar = "/avatar.png";

        if (res.ok) {
          const { user } = await res.json();
          if (!user.image)
            user.image = defaultAvatar;
          setLanguage(user.preferredLanguage ?? "fr");
          if (user.is2faEnabled && !user.twofaPassed) {
            setLoading(false);
            navigate("/2fa");
            return;
          }
          connectSocket();
          setUser(user);
        } else {
          setUser(null);
        }

      } catch {
        setUser(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [navigate]);

  // INVITATION TIMEOUT //

  useEffect(() => {
    if (!acceptedInvite) return;
    const timer = setInterval(() => {
      if (Date.now() > acceptedInvite.expiresAt)
        setAcceptedInvite(null);
    }, 1000);

    return () => clearInterval(timer);
  }, [acceptedInvite]);

  // HANDLERS //

  const handleGameInviteSent = (playerId: number, playerLogin: string) => {
    tournament.addPendingInvite(playerId, playerLogin);
  };

  const handleGameInviteAccept = (playerId: number, playerLogin: string) => {
    tournament.addPendingInvite(playerId, playerLogin);
    tournament.confirmInvite(playerId);

    const expiresAt = Date.now() + 3 * 60 * 1000;
    setAcceptedInvite({ playerId, expiresAt });

    setActiveCard(GameCardType.Invite);
    setInvitePlayerId(playerId);
    setGameState(GameState.Idle);
  };

const handlePlayCard = (type: GameCardType, playerId?: number) => {
    setActiveCard(type);
    if (playerId) {
      setInvitePlayerId(playerId);
      setGameState(GameState.Playing);
    }

    if (type === GameCardType.AI || (type === GameCardType.Invite && playerId)) {
      setNormalGameSessionId(crypto.randomUUID());
    }

    setGameState(GameState.Playing);
  };

  const logout = async () => {
    await fetch('https://localhost:8443/auth/logout', {
      method: 'POST',
      credentials: 'include',
    });
    window.location.href = '/';
  };

  const exitGame = () => {
    if (tournament.activeTournamentMatch || tournament.tournamentMatches.length > 0) {
      setGameState(GameState.Idle);
      return;
    }
    setActiveCard(null);
    setInvitePlayerId(undefined);
    setGameState(GameState.Idle);
    if (tournament.tournamentId)
      tournament.exitGame();
    else
      tournament.clearInvites();
  };

  if (loading) return <div>{translate("home.loading")}</div>;
  if (!user) return <div>{translate("home.denied")} <a href="/">{translate("home.loginLink")}</a>.</div>;

  return (
    <div className="homepage">

      {showSettings && user && (
        <SettingsModal
          user={{
            id: user.id,
            login: user.login,
            email: user.email || '',
            image: user.image,
            displayName: user.displayName,
            is2faEnabled: user.is2faEnabled,
          }}
          onClose={() => setShowSettings(false)}
          refreshUser={refreshUser}
        />
      )}
      {showHistory && (
        <MatchHistory onClose={() => setShowHistory(false)} />
      )}
      {tournament.nextMatchNotification && (
        <TournamentNotification
          playerAName={tournament.nextMatchNotification.playerAName}
          playerBName={tournament.nextMatchNotification.playerBName}
          onClose={tournament.dismissNextMatchNotification}
        />
      )}

      <div className={`title-container ${gameState === GameState.Playing ? 'compact' : ''}`}>
        <h3>{translate("home.title")}</h3>
        <h4>{translate("home.welcome", { name: user.login })}</h4>
      </div>

      {gameState === GameState.Playing && tournament.activeTournamentMatch ? (
        <GameArea
          onExit={exitGame}
          gameCardType={tournament.activeTournamentMatch.isAIOpponent ? GameCardType.AI : GameCardType.Invite}
          player1Name={tournament.activeTournamentMatch.playerAName}
          player2Name={tournament.activeTournamentMatch.playerBName}
          paused={showSettings || showHistory || menuOpen || !!tournament.nextMatchNotification}
          onGameEnd={async (result) => {
            const active = tournament.activeTournamentMatch;
            if (!active || !user) return;

            const p1Id = active.playerAId;
            const p2Id = active.playerBId;
            const matchId = active.matchId;

            tournament.handleTournamentMatchEnd(result.winner, result.scoreP1, result.scoreP2);

            if (typeof p1Id !== "number" || typeof p2Id !== "number") return;

            const isP1AI = p1Id < 0;
            const isP2AI = p2Id < 0;

            const player1Id = isP1AI ? `AI_${Math.abs(p1Id)}` : String(p1Id);
            const player2Id = isP2AI ? `AI_${Math.abs(p2Id)}` : String(p2Id);

           const sourceMatchId = tournament.tournamentId
              ? `tournament:${tournament.tournamentId}:${matchId}`
              : `tournament:local:${matchId}:${Date.now()}`;

            try {
              await fetch("https://localhost:8443/tournament/match-history/tournament/complete", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  player1Id,
                  player2Id,
                  winner: result.winner,
                  scoreP1: result.scoreP1,
                  scoreP2: result.scoreP2,
                  playedAt: new Date().toISOString(),
                  sourceMatchId,
                  opponentName: (isP1AI || isP2AI) ? "AI" : undefined,
                }),
              });
            } catch {
              // Handled: match result not reported, game state still updated
            }
          }}
        />
      ) : gameState === GameState.Playing && activeCard ? (
        <GameArea
          onExit={exitGame}
          gameCardType={activeCard}
          player1Name={user.displayName || user.login}
          player2Name={
            activeCard === GameCardType.AI
              ? "AI"
              : tournament.invitedPlayers.find(p => p.id === invitePlayerId)?.name || "Adversaire"
          }
          invitePlayerId={invitePlayerId}
          paused={showSettings || showHistory || menuOpen || !!tournament.nextMatchNotification}
          onGameEnd={async (result) => {
            if (!normalGameSessionId) return;

            const isAI = activeCard === GameCardType.AI;

            const player2Id = isAI
              ? "AI_1"
              : (invitePlayerId ? String(invitePlayerId) : null);

            if (!player2Id) return;

            try {
              await fetch("https://localhost:8443/tournament/match-history/normal/complete", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  player1Id: String(user.id),
                  player2Id,
                  winner: result.winner,
                  scoreP1: result.scoreP1,
                  scoreP2: result.scoreP2,
                  playedAt: new Date().toISOString(),
                  sourceMatchId: normalGameSessionId,
                  opponentName: isAI ? "AI" : undefined,
                }),
              });
            } catch {
              // Handled: match result not reported, game state still updated
            }

            setNormalGameSessionId(null);
          }}
        />
      ) : (
        <div className="boxes-wrapper">
          <div className="game-box">

            <GameBox
              gameState={gameState}
              invitedPlayers={tournament.invitedPlayers}
              onPlayCard={handlePlayCard}
              onStartTournament={() => {
                const started = tournament.startTournamentMatch();
                if (started) setGameState(GameState.Playing);
              }}
              onCloseTournament={() => {
                tournament.clearInvites();
                setActiveCard(null);
                setInvitePlayerId(undefined);
                setGameState(GameState.Idle);
              }}
              onChangeTournamentName={tournament.changeTournamentName}
              onNameSubmit={tournament.handleNameSubmit}
              tournamentId={tournament.tournamentId}
              tournamentName={tournament.tournamentName}
              tournamentPlayers={tournament.tournamentPlayers}
              tournamentMatches={tournament.tournamentMatches}
              currentUser={user ? { id: user.id, name: user.displayName || user.login } : undefined}
            />
            {tournament.availableTournaments.length > 0 && (
              <div className="tournament-wrapper">
                <TournamentList
                  tournaments={tournament.availableTournaments}
                  onJoin={tournament.joinTournament}
                />
              </div>
            )}
          </div>

          <ChatBox
            myUserId={user.id}
            onGameInviteSent={handleGameInviteSent}
            onGameInviteAccept={handleGameInviteAccept}
            availableTournaments={tournament.availableTournaments}
            onJoinTournament={tournament.joinTournament}
          />
        </div>
      )}

      <div className="profile-box">
        <div className="profile-area" onClick={() => setMenuOpen(!menuOpen)}>
          <div className="settings-box">
            <img className="avatar-home-page" src={user.image} alt="Avatar" />
          </div>
          <div className="login-home-page">{user.displayName}</div>
        </div>
      </div>

      {menuOpen && (
        <div className="profile-menu">
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setShowSettings(true);
            }}
          >
            {translate("menu.settings")}
          </button>

          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setShowHistory(true);
            }}
          >
            {translate("menu.history")}
          </button>

          <button type="button" onClick={logout}>
            {translate("menu.logout")}
          </button>


          <div style={{ marginTop: 10 }}>
            <LanguageDropdown
              language={language}
              onChange={async (newLang) => {
                setLanguage(newLang);

                // persist DB
                await fetch("/auth/language", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  credentials: "include",
                  body: JSON.stringify({ preferred_language: newLang }),
                });
              }}
            />
          </div>

          <div style={{ marginTop: 6, fontSize: 12, opacity: 0.7 }}>
            {translate("home.language")} {language}
          </div>
        </div>
      )}

    </div>
  );
}
