import { getDb } from "@/db";
import { dashboardData } from "@/db/queries";
import { homeSuggestions, type HomeStats } from "@/lib/assistant-turns";
import { ChatHome } from "./_components/chat-home";

/**
 * DEALDIGGA home (R-10): the main page is the AI conversation surface.
 * This server component reads real platform state to seed the greeting
 * (honest status line, suggestion chips, first-run integration); the
 * conversation itself is the client surface in _components/chat-home.tsx.
 * The former dashboard lives on /overview.
 */

export const dynamic = "force-dynamic";

export default function HomePage() {
  const db = getDb();
  const data = dashboardData(db);
  const activeTheses = data.theses.filter((t) => t.active);
  const rankedCount = Object.values(data.rankedByThesis).reduce((a, b) => a + b, 0);

  const stats: HomeStats = {
    companyCount: data.companyCount,
    unreadAlerts: data.unreadAlerts,
    rankedCount,
    enrichQueueCount: data.enrichQueueCount,
    pipelineCount: data.pipelineCount,
    activeThesisName: activeTheses[0]?.name,
  };

  const statusNote =
    data.companyCount === 0
      ? "No live data yet — ask for a company to research, or run the first registry scan below."
      : [
          `${data.companyCount} companies from live registries`,
          rankedCount > 0 ? `${rankedCount} ranked` : null,
          data.unreadAlerts > 0 ? `${data.unreadAlerts} unread alert${data.unreadAlerts === 1 ? "" : "s"}` : null,
          data.pipelineCount > 0 ? `${data.pipelineCount} pipeline deal${data.pipelineCount === 1 ? "" : "s"}` : null,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <ChatHome
      suggestions={homeSuggestions(stats)}
      statusNote={statusNote}
      firstRun={
        data.companyCount === 0
          ? { show: true, hasThesis: data.theses.length > 0, firstThesisId: activeTheses[0]?.id }
          : null
      }
    />
  );
}
