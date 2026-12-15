// Reads public GitHub data into profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const dir = new URL('./', import.meta.url);
const { username, projects } = JSON.parse(await readFile(new URL('config.json', dir), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN set: skipping fetch. Cards will use existing or sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.errors) {
    throw new Error(`GitHub API ${res.status}: ${JSON.stringify(body.errors ?? body.message ?? body)}`);
  }
  return body.data;
}

const main = await gql(
  `query($login: String!, $prs: String!, $issues: String!) {
    user(login: $login) {
      followers { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel weekday } }
        }
      }
    }
    prs: search(query: $prs, type: ISSUE) { issueCount }
    issues: search(query: $issues, type: ISSUE) { issueCount }
  }`,
  {
    login: username,
    prs: `author:${username} type:pr is:public`,
    issues: `author:${username} type:issue is:public`,
  },
);
if (!main.user) throw new Error(`GitHub user ${username} not found`);

// All-time commits: one query per year. Private repos are subtracted, so a personal token
// and the built-in Actions token agree.
let commits = 0;
for (const year of main.user.contributionsCollection.contributionYears) {
  const { user } = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          commitContributionsByRepository(maxRepositories: 100) {
            repository { isPrivate }
            contributions { totalCount }
          }
        }
      }
    }`,
    { login: username, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  const c = user.contributionsCollection;
  commits += c.totalCommitContributions;
  for (const r of c.commitContributionsByRepository) {
    if (r.repository.isPrivate) commits -= r.contributions.totalCount;
  }
}

let repos = 0;
let stars = 0;
let cursor = null;
do {
  const { user } = await gql(
    `query($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, privacy: PUBLIC) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            stargazerCount
          }
        }
      }
    }`,
    { login: username, cursor },
  );
  const page = user.repositories;
  repos = page.totalCount;
  for (const repo of page.nodes) {
    stars += repo.stargazerCount;
  }
  cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
} while (cursor);

// Languages come from the projects shown on the profile.
const projectLanguages = {};
for (const project of projects) {
  const [owner, name] = new URL(project.url).pathname.split('/').filter(Boolean);
  const { repository } = await gql(
    `query($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        languages(first: 50, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name } } }
      }
    }`,
    { owner, name },
  );
  projectLanguages[project.url] = Object.fromEntries(repository.languages.edges.map((e) => [e.node.name, e.size]));
}

const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];
const calendar = main.user.contributionsCollection.contributionCalendar;
const data = {
  commits,
  prs: main.prs.issueCount,
  issues: main.issues.issueCount,
  stars,
  repos,
  followers: main.user.followers.totalCount,
  projectLanguages,
  calendar: {
    total: calendar.totalContributions,
    weeks: calendar.weeks.map((w) =>
      w.contributionDays.map((d) => ({
        date: d.date,
        weekday: d.weekday,
        count: d.contributionCount,
        level: LEVELS.indexOf(d.contributionLevel),
      })),
    ),
  },
};
await mkdir(new URL('data/', dir), { recursive: true });
await writeFile(new URL('data/github.json', dir), JSON.stringify(data, null, 2) + '\n');
console.log(`Saved ${username}: ${calendar.totalContributions} contributions, ${commits} commits, ${repos} repos.`);
