// The ERPs' "*/5" Mail Sync workflow fires every 5-9 hours in practice, so the hub cron (on time) starts it itself.

export type MailSyncTarget = { system: string; repo: string; tokenSecret: string };

export const MAIL_SYNC_TARGETS: MailSyncTarget[] = [
  { system: "HC", repo: "Houzs-Century/Houzs-ERP", tokenSecret: "GH_DISPATCH_TOKEN_HOUZS_CENTURY" },
  { system: "HK", repo: "Houzs-IT/hookka-erp-testing", tokenSecret: "GH_DISPATCH_TOKEN_HOUZS_IT" },
  { system: "CARRES", repo: "Houzs-IT/Carres-Portal-v2", tokenSecret: "GH_DISPATCH_TOKEN_HOUZS_IT" },
];

export type KickResult = { system: string; status: number | "no-token" | "error"; detail?: string };

// A one-day look-back: runs are minutes apart, and the ERP drops what it already has by Message-ID.
const BODY = JSON.stringify({ ref: "main", inputs: { since_days: "1" } });

export async function kickMailSyncs(
  secrets: Record<string, string | undefined>,
  targets: MailSyncTarget[],
  fetcher: typeof fetch,
): Promise<KickResult[]> {
  return Promise.all(
    targets.map(async (target): Promise<KickResult> => {
      const token = secrets[target.tokenSecret];
      if (!token) return { system: target.system, status: "no-token" };
      try {
        const response = await fetcher(`https://api.github.com/repos/${target.repo}/actions/workflows/mail-sync.yml/dispatches`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "houzs-hub",
            "Content-Type": "application/json",
          },
          body: BODY,
        });
        return response.status === 204
          ? { system: target.system, status: 204 }
          : { system: target.system, status: response.status, detail: (await response.text()).slice(0, 200) };
      } catch (error) {
        return { system: target.system, status: "error", detail: String(error).slice(0, 200) };
      }
    }),
  );
}
