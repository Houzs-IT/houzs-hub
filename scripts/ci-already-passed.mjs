// A release repeats the checks only when nobody can show they passed on these very files.
// Usage in a workflow: node scripts/ci-already-passed.mjs <the checks' workflow file, e.g. ci.yml>
// Writes passed=true to $GITHUB_OUTPUT when the pull request behind this commit ran that
// workflow to a full pass and held the same tree. Anything else, an error included,
// writes nothing, and the checks run.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// pulls: [{ tree, runs }], each run as the Actions API returns it.
export function alreadyPassed({ tree, workflow, pulls }) {
  if (!tree) return null;
  for (const pull of pulls) {
    if (pull.tree !== tree) continue;
    const run = pull.runs.find((r) => r.path?.split('@')[0] === `.github/workflows/${workflow}` && r.event === 'pull_request');
    // The newest run decides: an old pass followed by a failure is a failure.
    if (run?.status === 'completed' && run.conclusion === 'success') return run.id;
  }
  return null;
}

async function main(workflow) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GH_TOKEN: token, GITHUB_OUTPUT: out } = process.env;
  const api = async (path) => {
    const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  };
  try {
    const { tree } = (await api(`commits/${sha}`)).commit;
    const merged = (await api(`commits/${sha}/pulls`)).filter((p) => p.merge_commit_sha === sha);
    const pulls = await Promise.all(merged.map(async (p) => ({
      tree: (await api(`commits/${p.head.sha}`)).commit.tree.sha,
      runs: (await api(`actions/workflows/${workflow}/runs?head_sha=${p.head.sha}&per_page=20`)).workflow_runs,
    })));
    const id = alreadyPassed({ tree: tree.sha, workflow, pulls });
    console.log(id ? `::notice::These files already passed ${workflow} in run ${id}.` : `No pass of ${workflow} on these files: the checks run.`);
    if (id) appendFileSync(out, 'passed=true\n');
  } catch (e) {
    console.log(`::warning::Could not look up earlier checks, so they run again: ${e.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2]);
