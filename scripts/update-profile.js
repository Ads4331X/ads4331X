const fs = require('fs');
const path = require('path');

const repoFullName = process.env.GITHUB_REPOSITORY || 'Ads4331X/Ads4331X';
const username = process.env.PROFILE_USERNAME || repoFullName.split('/')[0] || 'Ads4331X';
const token = (process.env.PROFILE_READ_TOKEN || '').trim();
const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
const perPage = 100;
const maxPages = 10;
const featuredLimit = 10;
const languageLimit = 8;
const topicLimit = 12;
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

function cleanText(value) {
  return String(value || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(value);
}

function collectStats(repositories, languageResults) {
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
  const lines = ['## GitHub activity', ''];

  lines.push('| Repositories | Stars | Forks |');
  lines.push('| ---: | ---: | ---: |');
  lines.push(`| ${formatNumber(stats.repositoryCount)} | ${formatNumber(stats.stars)} | ${formatNumber(stats.forks)} |`);
  lines.push('');

  lines.push('### Top languages');
  lines.push('');

  if (stats.languages.length === 0) {
    lines.push('No language data available yet.');
  } else {
    for (const [language, bytes] of stats.languages) {
      const percentage = stats.totalLanguageBytes ? ((bytes / stats.totalLanguageBytes) * 100).toFixed(1) : '0.0';
      lines.push(`- ${language} - ${percentage}%`);
    }
  }

  lines.push('');
  lines.push('### Technologies and topics');
  lines.push('');
  lines.push(stats.topics.length ? stats.topics.map(([topic]) => `\`${topic}\``).join(' ') : 'No topics added yet.');
  lines.push('');
  lines.push('### Recently updated repositories');
  lines.push('');

  if (repositories.length === 0) {
    lines.push('No repositories found.');
  } else {
    lines.push('| Repository | Description | Language | Stars | Forks |');
    lines.push('| --- | --- | --- | ---: | ---: |');

    for (const repo of repositories.slice(0, featuredLimit)) {
      const name = `[${cleanText(repo.name)}](${repo.html_url})`;
      const description = cleanText(repo.description) || '-';
      const language = repo.language || '-';
      lines.push(`| ${name} | ${description} | ${language} | ${formatNumber(repo.stargazers_count || 0)} | ${formatNumber(repo.forks_count || 0)} |`);
    }
  }

  lines.push('');
  lines.push(`_Last updated ${new Date().toISOString().slice(0, 10)}._`);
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

  const repositories = (await fetchAll(endpoint)).filter(
    (repo) => repo.full_name.toLowerCase() !== repoFullName.toLowerCase()
  );
  const languageResults = await mapWithConcurrency(repositories, 5, async (repo) => {
    try {
      return await request(`/repos/${encodeURIComponent(repo.full_name)}/languages`);
    } catch (error) {
      console.warn(`Skipping language data for ${repo.full_name}: ${error.message}`);
      return {};
    }
  });

  const stats = collectStats(repositories, languageResults);
  const section = renderSection(repositories, stats);
  const readmePath = path.join(process.cwd(), 'README.md');
  const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : `# ${username}\n`;

  fs.writeFileSync(readmePath, updateReadme(readme, section), 'utf8');
  console.log(`Updated README.md with ${stats.repositoryCount} repositories.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
