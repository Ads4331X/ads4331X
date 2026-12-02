const fs = require('fs');
const path = require('path');

const repoFullName = process.env.GITHUB_REPOSITORY || 'Ads4331X/Ads4331X';
const username = process.env.PROFILE_USERNAME || repoFullName.split('/')[0] || 'Ads4331X';
const token = (process.env.PROFILE_READ_TOKEN || '').trim();
const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
const perPage = 100;
const maxPages = 10;
const featuredLimit = 6;
const languageLimit = 8;
const topicLimit = 18;
const externalRepos = new Set(['surf', 'expo']);
const fallbackDescriptions = {
  surf: 'Forked Surf experiment for bringing the modern web to older iOS devices.'
};
const startMarker = '<!-- PROFILE-STATS:START -->';
const endMarker = '<!-- PROFILE-STATS:END -->';

async function request(endpoint) {
  const url = /^https?:\/\//.test(endpoint) ? endpoint : `${apiBase}${endpoint}`;
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'profile-readme-updater',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`GitHub API returned ${response.status} for ${endpoint}: ${body.slice(0, 300)}`);
  }

  return response.json();
}

async function fetchAll(endpoint) {
  const results = [];

  for (let page = 1; page <= maxPages; page += 1) {
    const separator = endpoint.includes('?') ? '&' : '?';
    const items = await request(`${endpoint}${separator}per_page=${perPage}&page=${page}`);

    if (!Array.isArray(items)) {
      throw new Error(`Expected a list from ${endpoint}`);
    }

    results.push(...items);

    if (items.length < perPage) {
      break;
    }
  }

  return results;
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function repoPath(fullName) {
  return fullName.split('/').map(encodeURIComponent).join('/');
}

function cleanText(value) {
  return String(value || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(value);
}

function isExternal(repo) {
  return repo.fork || externalRepos.has(repo.name.toLowerCase());
}

function repoDescription(repo) {
  return cleanText(repo.description) || fallbackDescriptions[repo.name.toLowerCase()] || 'Personal project.';
}

function repoStack(repo) {
  const topics = (repo.topics || []).slice(0, 4);
  if (topics.length > 0) {
    return topics.map((topic) => `\`${cleanText(topic)}\``).join(' ');
  }

  return repo.language ? `\`${cleanText(repo.language)}\`` : '-';
}

function shareBar(percentage) {
  const filled = Math.max(0, Math.min(20, Math.round(percentage / 5)));
  return `${'█'.repeat(filled)}${'░'.repeat(20 - filled)}`;
}

function collectStats(repositories, languageResults, followers) {
  const languageBytes = new Map();
  const topicCounts = new Map();

  for (const languages of languageResults) {
    for (const [language, bytes] of Object.entries(languages || {})) {
      languageBytes.set(language, (languageBytes.get(language) || 0) + bytes);
    }
  }

  for (const repo of repositories) {
    for (const topic of repo.topics || []) {
      topicCounts.set(topic, (topicCounts.get(topic) || 0) + 1);
    }
  }

  return {
    repositoryCount: repositories.length,
    stars: repositories.reduce((sum, repo) => sum + (repo.stargazers_count || 0), 0),
    forks: repositories.reduce((sum, repo) => sum + (repo.forks_count || 0), 0),
    followers,
    languages: [...languageBytes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, languageLimit),
    topics: [...topicCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, topicLimit),
    totalLanguageBytes: [...languageBytes.values()].reduce((sum, bytes) => sum + bytes, 0)
  };
}

function renderSection(repositories, stats) {
  const ownRepositories = repositories.filter((repo) => !isExternal(repo));
  const featured = [...ownRepositories]
    .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0) || new Date(b.pushed_at) - new Date(a.pushed_at))
    .slice(0, featuredLimit);
  const sortedRepositories = [...repositories].sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at));
  const lines = [];

  lines.push('## GitHub snapshot');
  lines.push('');
  lines.push('| Repositories | Stars | Forks | Followers |');
  lines.push('| :---: | :---: | :---: | :---: |');
  lines.push(`| **${formatNumber(stats.repositoryCount)}** | **${formatNumber(stats.stars)}** | **${formatNumber(stats.forks)}** | **${formatNumber(stats.followers)}** |`);
  lines.push('');

  lines.push('### Most used languages');
  lines.push('');

  if (stats.languages.length === 0) {
    lines.push('Language data will appear after the next successful run.');
  } else {
    lines.push('| Language | Share |');
    lines.push('| --- | --- |');

    for (const [language, bytes] of stats.languages) {
      const percentage = stats.totalLanguageBytes ? (bytes / stats.totalLanguageBytes) * 100 : 0;
      lines.push(`| ${cleanText(language)} | \`${shareBar(percentage)}\` ${percentage.toFixed(1)}% |`);
    }
  }

  lines.push('');
  lines.push('### Technologies and topics');
  lines.push('');

  if (stats.topics.length === 0) {
    lines.push('Topics will appear after the next successful run.');
  } else {
    lines.push(stats.topics.map(([topic, count]) => `\`${cleanText(topic)}\` ×${count}`).join(' '));
  }

  lines.push('');
  lines.push('### Featured projects');
  lines.push('');

  if (featured.length === 0) {
    lines.push('No projects found yet.');
  } else {
    lines.push('| Project | Description | Stack |');
    lines.push('| --- | --- | --- |');

    for (const repo of featured) {
      lines.push(`| **[${cleanText(repo.name)}](${repo.html_url})** | ${repoDescription(repo)} | ${repoStack(repo)} |`);
    }
  }

  lines.push('');
  lines.push('<details>');
  lines.push(`<summary><strong>Browse all ${formatNumber(repositories.length)} repositories</strong></summary>`);
  lines.push('');
  lines.push('| Repository | Description | Stack | Stars |');
  lines.push('| --- | --- | --- | ---: |');

  for (const repo of sortedRepositories) {
    const name = isExternal(repo) ? `${cleanText(repo.name)} (fork)` : cleanText(repo.name);
    lines.push(`| [${name}](${repo.html_url}) | ${repoDescription(repo)} | ${repoStack(repo)} | ${formatNumber(repo.stargazers_count || 0)} |`);
  }

  lines.push('');
  lines.push('</details>');
  lines.push('');
  lines.push(`_Updated automatically by [GitHub Actions](https://github.com/${repoFullName}/actions/workflows/update-profile.yml) on ${new Date().toISOString().slice(0, 10)}._`);
  return lines.join('\n');
}

function updateReadme(readme, section) {
  const block = `${startMarker}\n${section}\n${endMarker}`;
  const startIndex = readme.indexOf(startMarker);
  const endIndex = readme.indexOf(endMarker);

  if (startIndex !== -1 && endIndex !== -1 && endIndex > startIndex) {
    return `${readme.slice(0, startIndex)}${block}${readme.slice(endIndex + endMarker.length)}`;
  }

  if (startIndex !== -1 || endIndex !== -1) {
    throw new Error('README.md contains only one stats marker; remove it or add the matching marker.');
  }

  const separator = !readme || readme.endsWith('\n') ? '' : '\n';
  return `${readme}${separator}\n${block}\n`;
}

async function main() {
  const endpoint = token
    ? '/user/repos?affiliation=owner&sort=updated&direction=desc'
    : `/users/${encodeURIComponent(username)}/repos?sort=updated&direction=desc`;

  const allRepositories = (await fetchAll(endpoint)).filter(
    (repo) => repo.full_name.toLowerCase() !== repoFullName.toLowerCase()
  );
  const ownRepositories = allRepositories.filter((repo) => !isExternal(repo));
  const languageResults = await mapWithConcurrency(ownRepositories, 5, async (repo) => {
    try {
      return await request(`/repos/${repoPath(repo.full_name)}/languages`);
    } catch (error) {
      console.warn(`Skipping language data for ${repo.full_name}: ${error.message}`);
      return {};
    }
  });

  let followers = 0;
  try {
    const profile = await request(`/users/${encodeURIComponent(username)}`);
    followers = profile.followers || 0;
  } catch (error) {
    console.warn(`Skipping follower count: ${error.message}`);
  }

  const stats = collectStats(ownRepositories, languageResults, followers);
  const section = renderSection(allRepositories, stats);
  const readmePath = path.join(process.cwd(), 'README.md');
  const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : `# ${username}\n`;

  fs.writeFileSync(readmePath, updateReadme(readme, section), 'utf8');
  console.log(`Updated README.md with ${stats.repositoryCount} original repositories and ${allRepositories.length} total.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
