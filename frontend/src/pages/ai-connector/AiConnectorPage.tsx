import { useCallback, useEffect, useState } from "react";
import { Bot, Copy, RefreshCw } from "lucide-react";
import AiApprovals from "./AiApprovals";
import AiBriefCard from "./AiBriefCard";
import AdminView from "./AdminView";
import AiActionSwitches from "./AiActionSwitches";
import SwitchHistory from "./SwitchHistory";
import { Button, Section, cn, hub, when } from "./connector-kit";
import type { Overview } from "./connector-kit";

type MyApp = { tokenId: string; app: string; connectedAt: string | null; lastUsedAt: string | null };
type Me = { allowed: boolean; isAdmin: boolean; pendingRequest: { id: string; createdAt: string | null } | null; connectorUrl: string; apps: MyApp[] };

function ConnectorUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded-lg border border-line bg-surface-2 px-3 py-2 text-body text-ink">{url}</code>
      <Button
        variant="secondary"
        icon={<Copy size={14} />}
        onClick={() => {
          void navigator.clipboard.writeText(url).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

function HowTo({ url }: { url: string }) {
  const [tab, setTab] = useState<"claude" | "chatgpt">("claude");
  const steps =
    tab === "claude"
      ? ["Open Claude: Settings > Connectors > Add custom connector.", "Name: Houzs IT Hub. URL: the connector address above.", "Press Connect, sign in to the hub if asked, then press Allow.", "Ask a question in a new chat, e.g. \"How many tickets are open, by system, and is anything down?\""]
      : ["Open ChatGPT: Settings > Apps & Connectors > Advanced > turn on Developer mode.", "Create a connector: name Houzs IT Hub, URL the connector address above, authentication OAuth.", "Sign in to the hub when asked, then press Allow.", "In a new chat, choose the Houzs IT Hub connector and ask your question."];
  return (
    <Section title="How to connect" sub="Works with Claude and ChatGPT (and any app that supports remote MCP connectors).">
      <div className="px-4 pb-4 pt-3 sm:px-5">
        <div className="mb-3 flex gap-2" role="tablist">
          {(["claude", "chatgpt"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn("rounded-lg px-3 py-1.5 text-sm", tab === t ? "bg-primary text-primary-on" : "bg-surface-2 text-ink-subtle")}
            >
              {t === "claude" ? "Claude" : "ChatGPT"}
            </button>
          ))}
        </div>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-subtle">
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <div className="mt-3">
          <ConnectorUrl url={url} />
        </div>
      </div>
    </Section>
  );
}

export default function AiConnectorPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [ov, setOv] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [requesting, setRequesting] = useState(false);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const abortController = new AbortController();
    void (async () => {
      try {
        const meResult = await hub.get<Me>("/me", { signal: abortController.signal });
        setMe(meResult);
        if (meResult.isAdmin) setOv(await hub.get<Overview>("/admin/overview", { signal: abortController.signal }));
      } catch (error) {
        if (!abortController.signal.aborted) setErr(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => abortController.abort();
  }, [tick]);

  const request = async () => {
    setRequesting(true);
    try {
      await hub.post("/me/request", {});
      reload();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setRequesting(false);
    }
  };

  const isAdminLayout = Boolean(me?.isAdmin && ov?.actions);
  return (
    // Layout's <main> is overflow-hidden, so the page scrolls inside itself (h-full overflow-auto).
    // relative: keeps the absolute sr-only label inside instead of stretching the document.
    <div className="relative h-full overflow-auto">
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-on" aria-hidden="true">
            <Bot size={20} />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-ink">AI Connector</h1>
            <p className="text-sm text-ink-subtle">Ask Claude or ChatGPT about the hub, with only what your own login can see. It changes things only if your admin turned AI actions on, only what your own login may change, and only after you confirm. High-risk changes are never done from the chat: they wait here for your Approve.</p>
          </div>
        </div>
        <Button variant="secondary" icon={<RefreshCw size={14} />} onClick={reload}>
          Refresh
        </Button>
      </div>

      {err && (
        <div role="alert" className="rounded-lg border border-err/40 bg-err-bg p-3 text-sm text-err">
          {err}
        </div>
      )}
      {!me && !err && <p className="text-sm text-ink-subtle">Loading…</p>}

      {/* The AI Connector layout every system shares: docs/ai-connector-page-spec.md */}
      {isAdminLayout && ov?.actions && (
        <>
          <AiActionSwitches a={ov.actions} reload={reload} />
          <AiApprovals key={tick} showEmpty />
          <SwitchHistory key={`history-${tick}`} />
        </>
      )}

      {me && (
        <Section title="Your connector address" sub={me.allowed ? "Paste it into your AI app (steps below)." : "AI Connector is not turned on for you yet."}>
          <div className="px-4 py-3 sm:px-5">
            {me.allowed ? (
              <ConnectorUrl url={me.connectorUrl} />
            ) : me.pendingRequest ? (
              <p className="text-sm text-ink-subtle">Request sent {when(me.pendingRequest.createdAt)}. You will be able to connect once it is approved.</p>
            ) : (
              <Button disabled={requesting} onClick={() => void request()}>
                Request access
              </Button>
            )}
          </div>
        </Section>
      )}

      {me && !isAdminLayout && <AiApprovals key={tick} />}

      {me?.allowed && <AiBriefCard />}

      {me?.isAdmin && ov && <AdminView ov={ov} reload={reload} />}

      {me && me.apps.length > 0 && (
        <Section title="My connected apps">
          <ul className="divide-y divide-line">
            {me.apps.map((connectedApp) => (
              <li key={connectedApp.tokenId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div>
                  <div className="font-medium text-ink">{connectedApp.app}</div>
                  <div className="text-xs text-ink-subtle">
                    connected {when(connectedApp.connectedAt)} · last used {when(connectedApp.lastUsedAt)}
                  </div>
                </div>
                <Button
                  variant="danger"
                  onClick={() =>
                    void hub
                      .post("/me/revoke", { tokenId: connectedApp.tokenId })
                      .then(reload)
                      .catch((error: unknown) => setErr(error instanceof Error ? error.message : String(error)))
                  }
                >
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {me?.allowed && <HowTo url={me.connectorUrl} />}
    </div>
    </div>
  );
}
