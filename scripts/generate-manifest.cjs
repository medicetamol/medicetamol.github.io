// Writes src/data/manifest.json: the question counts bundled into the site as an instant first paint.
// The app refreshes them from the API at runtime (see src/data/manifestStore.ts), so this is only a snapshot.
//   1) preferred: download the counts from the API (works in the GitHub Actions build)
//   2) fallback:  count the questions in the local PYQs folder (if it still exists)
//   3) otherwise: keep the committed manifest.json untouched
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const pyqsDir = path.join(root, 'PYQs');
const outDir = path.join(root, 'src', 'data');
const outFile = path.join(outDir, 'manifest.json');
const API_BASE = process.env.VITE_API_BASE || 'https://api.medicetamol.workers.dev';

function write(manifest, source) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2));
  console.log(`Generated manifest.json from ${source}.`);
}

function fromApi(exams) {
  const manifest = {};
  for (const [exam, subjects] of Object.entries(exams)) {
    manifest[exam] = {};
    for (const [subject, topics] of Object.entries(subjects)) {
      manifest[exam][subject] = { total: Object.values(topics).reduce((a, b) => a + b, 0), topics };
    }
  }
  return manifest;
}

function fromFolder() {
  const manifest = {};
  const exams = fs.readdirSync(pyqsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  for (const exam of exams) {
    const examDir = path.join(pyqsDir, exam);
    manifest[exam] = {};
    const subjects = fs.readdirSync(examDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    for (const subjectId of subjects) {
      const qFile = path.join(examDir, subjectId, 'questions.json');
      if (!fs.existsSync(qFile)) { manifest[exam][subjectId] = { total: 0, topics: {} }; continue; }
      try {
        const parsed = JSON.parse(fs.readFileSync(qFile, 'utf-8'));
        const list = Array.isArray(parsed) ? parsed : [];
        const topics = {};
        for (const q of list) if (q.t) topics[q.t] = (topics[q.t] || 0) + 1;
        manifest[exam][subjectId] = { total: list.length, topics };
      } catch {
        manifest[exam][subjectId] = { total: 0, topics: {} };
      }
    }
  }
  return manifest;
}

(async () => {
  try {
    const res = await fetch(`${API_BASE}/api/v2/manifest?s=0`, { headers: { Origin: process.env.SITE_ORIGIN || 'https://medicetamol.github.io' } });
    if (res.ok) {
      const data = await res.json();
      if (data && data.exams && Object.keys(data.exams).length > 0) {
        write(fromApi(data.exams), `the API (version ${data.stamp})`);
        return;
      }
    }
    console.warn(`API manifest not usable (status ${res.status}).`);
  } catch (e) {
    console.warn('Could not reach the API for the manifest:', e.message);
  }
  if (fs.existsSync(pyqsDir)) {
    write(fromFolder(), 'the local PYQs folder');
  } else {
    console.warn('No API and no PYQs folder: keeping the existing src/data/manifest.json.');
  }
})();
