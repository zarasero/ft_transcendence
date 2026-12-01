import { useEffect, useState } from "react";
import "../../style/chat/profileModal.css";
import { useMatchHistory } from "../../hooks/useMatchHistory";
import { API_BASE } from "../../api";
import { useLanguage } from "../../language/LanguageContext.tsx";

type User = {
  id: number;
  login: string;
  avatar: string | null;
};

export default function MatchHistory({ onClose }: { onClose: () => void }) {
  const { items, loading, error } = useMatchHistory();
  const [usersMap, setUsersMap] = useState<Map<string, string>>(new Map());
  const { translate } = useLanguage();

  useEffect(() => {
    const fetchUsers = async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/api/users`, {
          credentials: "include",
        });
        if (res.ok) {
          const users = (await res.json()) as User[];
          const map = new Map<string, string>();
          users.forEach((u) => {
            map.set(String(u.id), u.login);
          });
          setUsersMap(map);
        }
      } catch {
        // Handled: users map stays empty, IDs shown as fallback
      }
    };

    if (items.some((m: any) => (m.opponent_kind ?? "USER") === "USER")) {
      fetchUsers();
    }
  }, [items]);

  const renderContent = () => {
    if (loading) return <div>{translate("history.load")}</div>;
    if (error) return <div>{translate("history.errload")} {error}</div>;
    if (!items.length) return <div>{translate("history.nullmatch")}</div>;

    return (
      <ul className="match-history-list">
        {items.map((m: any) => {
          const date = new Date(m.played_at);
          const formattedDate = isNaN(date.getTime())
            ? m.played_at
            : date.toLocaleString(undefined, {
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              });

          const outcomeLabel = m.result === "WIN" ? translate("history.win") : translate("history.lose");
          const typeLabel = m.match_type === "TOURNAMENT" ? translate("history.tournament") : "1v1 ";

          const kind: "USER" | "AI" | "GUEST" = (m.opponent_kind ?? "USER") as any;

          let opponentName =
            kind !== "USER"
              ? (m.opponent_name || (kind === "AI" ? "AI" : "Guest"))
              : (usersMap.get(String(m.opponent_id)) || m.opponent_name || "👤 Guest");
			if (opponentName === "AI")
				opponentName = "🤖 AI";

          return (
            <li key={m.id} className="match-history-item">
              <div className="match-history-main">
                <span className={`match-result match-result-${m.result.toLowerCase()}`}>
                  {outcomeLabel}
                </span>
                <span className="match-vs">vs {opponentName} </span>
                <span className="match-score">
                  {m.score_for} : {m.score_against}
                </span>
              </div>
              <div className="match-history-meta">
                <span className="match-type">{typeLabel}</span>
                <span className="match-date">{formattedDate}</span>
              </div>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="settings-overlay" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
        <h3>{translate("menu.history")}</h3>
        <button className="close-btn" onClick={onClose}>
          ✕
        </button>
        <div className="match-history-body">{renderContent()}</div>
      </div>
    </div>
  );
}
