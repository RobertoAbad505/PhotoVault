const scanButton = document.getElementById('scan-button');
const locationsInput = document.getElementById('locations');
const statusBox = document.getElementById('scan-status');
const resultsSection = document.getElementById('results');
const groupsList = document.getElementById('groups-list');
const formatFilter = document.getElementById('format-filter');
const sortFilter = document.getElementById('sort-filter');
const RAW_EXTENSIONS = new Set(['3fr','arw','cr2','cr3','crw','dcr','dng','erf','fff','iiq','k25','kdc','mef','mos','mrw','nef','nrw','orf','pef','raf','raw','rw2','rwl','sr2','srf','x3f']);
let activeScanId = null;
let currentReport = null;

function formatBytes(value) {
  if (!Number.isFinite(value)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${Number(amount.toFixed(2))} ${units[unit]}`;
}

function fileParts(path) {
  const normalized = path.replace(/\\/g, '/');
  const pieces = normalized.split('/');
  const name = pieces.pop() || path;
  const extension = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  return { name, parent: pieces.join('/') || normalized, extension };
}

function setBusy(isBusy) {
  scanButton.disabled = isBusy;
  scanButton.innerHTML = isBusy ? '<span class="button-icon">◌</span> Scanning…' : '<span class="button-icon">⌕</span> Start scan';
  statusBox.hidden = !isBusy;
}

function setStatus(title, detail, count) {
  document.getElementById('status-title').textContent = title;
  document.getElementById('status-detail').textContent = detail || ' '; 
  document.getElementById('progress-count').textContent = typeof count === 'string' ? count : `${count || 0} files`;
}

async function startScan() {
  const locations = locationsInput.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (!locations.length) {
    locationsInput.focus();
    locationsInput.setCustomValidity('Enter at least one folder or file path.');
    locationsInput.reportValidity();
    return;
  }
  locationsInput.setCustomValidity('');
  currentReport = null;
  resultsSection.hidden = true;
  setBusy(true);
  setStatus('Starting scan…', 'Checking selected locations', 0);
  try {
    const response = await fetch('/api/scans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locations })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not start the scan');
    activeScanId = data.scan_id;
    pollScan();
  } catch (error) {
    setBusy(false);
    setStatus('Could not start scan', error.message, 0);
    statusBox.hidden = false;
  }
}

async function pollScan() {
  if (!activeScanId) return;
  try {
    const response = await fetch(`/api/scans/${activeScanId}`, { cache: 'no-store' });
    const state = await response.json();
    if (!response.ok) throw new Error(state.detail || 'Could not read scan status');
    if (state.status === 'running') {
      if (state.stage === 'hashing') {
        setStatus('Comparing file contents…', state.current_path || 'Checking same-size files with SHA-256', `${state.hash_candidates} / ${state.hash_total} candidates`);
      } else {
        setStatus('Scanning files…', state.current_path || 'Reading selected locations', state.files_scanned);
      }
      window.setTimeout(pollScan, 850);
      return;
    }
    setBusy(false);
    if (state.status === 'failed') {
      setStatus('Scan could not finish', state.error || 'Unknown error', state.files_scanned);
      statusBox.hidden = false;
      return;
    }
    statusBox.hidden = true;
    const reportResponse = await fetch(`/api/scans/${activeScanId}/report`, { cache: 'no-store' });
    const report = await reportResponse.json();
    if (!reportResponse.ok) throw new Error(report.detail || 'Could not load scan report');
    currentReport = report;
    renderReport(report);
  } catch (error) {
    setBusy(false);
    setStatus('Could not load scan results', error.message, 0);
    statusBox.hidden = false;
  }
}

function renderReport(report) {
  resultsSection.hidden = false;
  const scan = report.scan;
  const duplicates = report.duplicates;
  document.getElementById('metric-files').textContent = Number(scan.files_scanned).toLocaleString();
  document.getElementById('metric-total-size').textContent = `${formatBytes(scan.total_bytes)} total data`;
  document.getElementById('metric-groups').textContent = Number(duplicates.group_count).toLocaleString();
  document.getElementById('metric-copies').textContent = Number(duplicates.extra_copies).toLocaleString();
  document.getElementById('metric-savings').textContent = formatBytes(duplicates.potentially_reclaimable_bytes);
  document.getElementById('incomplete-banner').hidden = scan.complete;
  document.getElementById('group-count-label').textContent = `(${duplicates.group_count})`;
  renderFormatOptions(duplicates.groups);
  renderGroups();
  renderIssues(scan);
  resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderFormatOptions(groups) {
  const selected = formatFilter.value;
  const formats = new Set();
  groups.forEach(group => group.files.forEach(path => {
    const extension = fileParts(path).extension;
    formats.add(extension || 'no extension');
  }));
  formatFilter.replaceChildren(new Option('All formats', 'all'));
  [...formats].sort().forEach(format => {
    const label = format === 'no extension' ? format : `.${format}`;
    formatFilter.add(new Option(label, format));
  });
  if ([...formatFilter.options].some(option => option.value === selected)) formatFilter.value = selected;
}

function renderGroups() {
  if (!currentReport) return;
  const groups = currentReport.duplicates.groups.map((group, index) => ({ ...group, originalIndex: index }));
  const selectedFormat = formatFilter.value;
  const visible = groups.filter(group => selectedFormat === 'all' || group.files.some(path => (fileParts(path).extension || 'no extension') === selectedFormat));
  visible.sort((a, b) => sortFilter.value === 'largest' ? b.size_bytes - a.size_bytes : a.size_bytes - b.size_bytes);
  groupsList.replaceChildren();
  document.getElementById('empty-state').hidden = visible.length !== 0;
  visible.forEach((group, visibleIndex) => groupsList.appendChild(makeGroupCard(group, visibleIndex + 1)));
}

function makeGroupCard(group, visibleNumber) {
  const card = document.createElement('article');
  card.className = 'group-card';
  const header = document.createElement('div');
  header.className = 'group-header';
  const title = document.createElement('div');
  title.className = 'group-title';
  const number = document.createElement('span');
  number.className = 'group-number';
  number.textContent = `GROUP ${String(visibleNumber).padStart(2, '0')}`;
  const titleText = document.createElement('strong');
  titleText.textContent = `${group.files.length} identical files`;
  const note = document.createElement('span');
  note.textContent = `· ${group.files.length - 1} extra ${group.files.length === 2 ? 'copy' : 'copies'}`;
  title.append(number, titleText, note);
  const size = document.createElement('span');
  size.className = 'group-bytes';
  size.textContent = formatBytes(group.size_bytes);
  header.append(title, size);
  card.appendChild(header);

  const fileCards = document.createElement('div');
  fileCards.className = 'file-cards';
  group.files.forEach((path, fileIndex) => fileCards.appendChild(makeFileCard(path, group, fileIndex)));
  card.appendChild(fileCards);
  return card;
}

function makeFileCard(path, group, fileIndex) {
  const { name, parent, extension } = fileParts(path);
  const card = document.createElement('article');
  card.className = 'file-card';
  const preview = document.createElement('div');
  preview.className = 'preview-wrap';
  const image = document.createElement('img');
  image.alt = `Preview of ${name}`;
  image.loading = 'lazy';
  image.src = `/api/scans/${activeScanId}/groups/${group.originalIndex}/files/${fileIndex}/preview`;
  image.onerror = () => {
    image.remove();
    const fallback = document.createElement('div');
    fallback.className = 'preview-placeholder';
    if (RAW_EXTENSIONS.has(extension)) {
      fallback.innerHTML = '<span class="raw-mark">RAW FILE</span>Preview is unavailable for this format or camera. Duplicate detection is unaffected.';
    } else {
      fallback.textContent = 'A preview is not available for this file format.';
    }
    preview.appendChild(fallback);
  };
  preview.appendChild(image);

  const info = document.createElement('div');
  info.className = 'file-info';
  const fileName = document.createElement('div');
  fileName.className = 'file-name';
  fileName.title = name;
  fileName.textContent = name;
  const filePath = document.createElement('div');
  filePath.className = 'file-path';
  filePath.title = parent;
  filePath.textContent = parent;
  const meta = document.createElement('div');
  meta.className = 'file-meta';
  const pill = document.createElement('span');
  pill.className = 'format-pill';
  pill.textContent = extension ? `.${extension.toUpperCase()}` : 'NO EXTENSION';
  const fileSize = document.createElement('span');
  fileSize.className = 'file-size';
  fileSize.textContent = formatBytes(group.size_bytes);
  meta.append(pill, fileSize);
  info.append(fileName, filePath, meta);
  card.append(preview, info);
  return card;
}

function renderIssues(scan) {
  const issuePanel = document.getElementById('issues-panel');
  const issues = [...(scan.issues || []), ...(scan.hash_issues || [])];
  issuePanel.hidden = issues.length === 0;
  const list = document.getElementById('issues-list');
  list.replaceChildren();
  issues.forEach(issue => {
    const item = document.createElement('li');
    item.textContent = `${issue.path}: ${issue.message}`;
    list.appendChild(item);
  });
}

async function downloadReport() {
  if (!activeScanId || !currentReport) return;
  try {
    const response = await fetch(`/api/scans/${activeScanId}/report`);
    if (!response.ok) throw new Error('Report download failed');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `photovault-report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    window.alert(error.message);
  }
}

scanButton.addEventListener('click', startScan);
formatFilter.addEventListener('change', renderGroups);
sortFilter.addEventListener('change', renderGroups);
document.getElementById('download-report').addEventListener('click', downloadReport);
