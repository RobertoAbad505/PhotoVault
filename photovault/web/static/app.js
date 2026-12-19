const scanButton = document.getElementById('scan-button');
const locationsInput = document.getElementById('locations');
const statusBox = document.getElementById('scan-status');
const resultsSection = document.getElementById('results');
const groupsList = document.getElementById('groups-list');
const formatFilter = document.getElementById('format-filter');
const sortFilter = document.getElementById('sort-filter');
const workflowMode = document.getElementById('workflow-mode');
const destinationControls = document.getElementById('destination-controls');
const destinationInput = document.getElementById('destination-path');
const importNameInput = document.getElementById('import-name');
const autoSelectKeepers = document.getElementById('auto-select-keepers');
const dryRunOnly = document.getElementById('dry-run-only');
const RAW_EXTENSIONS = new Set(['3fr','arw','cr2','cr3','crw','dcr','dng','erf','fff','iiq','k25','kdc','mef','mos','mrw','nef','nrw','orf','pef','raf','raw','rw2','rwl','sr2','srf','x3f']);
const VIDEO_EXTENSIONS = new Set(['3g2','3gp','asf','avi','m2ts','m4v','mkv','mov','mp4','mpeg','mpg','mts','webm','wmv']);
const AUDIO_EXTENSIONS = new Set(['aac','aif','aiff','alac','flac','m4a','mp3','ogg','wav','wma']);
const PATHS_STORAGE_KEY = 'photovault.dev.paths.v1';
let activeScanId = null;
let currentReport = null;
let currentPlan = null;
let preferredFilesByGroup = {};
let currentScanLocations = [];
let scanInputsAreStale = false;
let reportIsStale = false;
let lastExternalDestination = '';
let planBuildTimer = null;

function persistPaths() {
  try {
    if (!document.getElementById('remember-paths').checked) {
      localStorage.removeItem(PATHS_STORAGE_KEY);
      return;
    }
    localStorage.setItem(PATHS_STORAGE_KEY, JSON.stringify({
      locations: locationsInput.value,
      destination: destinationInput.value,
      importName: importNameInput.value
    }));
  } catch (_) {
    // The interface remains usable when browser storage is disabled.
  }
}

function restorePaths() {
  try {
    const saved = JSON.parse(localStorage.getItem(PATHS_STORAGE_KEY) || '{}');
    if (typeof saved.locations === 'string') locationsInput.value = saved.locations;
    if (typeof saved.destination === 'string') {
      destinationInput.value = saved.destination;
      const savedSources = locationsInput.value.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
      if (savedSources.length !== 1 || saved.destination !== savedSources[0]) lastExternalDestination = saved.destination;
    }
    if (typeof saved.importName === 'string') importNameInput.value = saved.importName;
  } catch (_) {
    try { localStorage.removeItem(PATHS_STORAGE_KEY); } catch (_) { /* Storage unavailable. */ }
  }
}

async function chooseFolder(kind) {
  const button = document.getElementById(kind === 'source' ? 'choose-source-folder' : 'choose-destination-folder');
  const originalMarkup = kind === 'source'
    ? '＋ <span>Choose source folder</span>'
    : 'Choose destination';
  button.disabled = true;
  button.textContent = 'Opening folder picker…';
  try {
    const response = await fetch(`/api/dialog/folder?kind=${kind}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not open the folder picker');
    if (data.cancelled || !data.path) return;
    if (kind === 'destination') {
      destinationInput.value = data.path;
      destinationInput.dispatchEvent(new Event('input'));
      return;
    }
    const existing = locationsInput.value.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
    if (!existing.includes(data.path)) existing.push(data.path);
    locationsInput.value = existing.join('\n');
    locationsInput.dispatchEvent(new Event('input'));
  } catch (error) {
    window.alert(error.message);
  } finally {
    button.disabled = false;
    button.innerHTML = originalMarkup;
  }
}

function invalidatePlan() {
  currentPlan = null;
  document.getElementById('import-plan-result').hidden = true;
  if (currentReport && ['import', 'organize'].includes(workflowMode.value)) {
    renderGroups();
    if (workflowMode.value === 'organize' && !scanInputsAreStale) scheduleInPlacePlanBuild();
  }
}

function scheduleInPlacePlanBuild() {
  window.clearTimeout(planBuildTimer);
  const status = document.getElementById('plan-build-status');
  status.hidden = false;
  status.textContent = 'Preparing the organization plan…';
  planBuildTimer = window.setTimeout(() => buildImportPlan(), 180);
}

function showScanSummary(text, state = 'complete') {
  document.getElementById('scan-settings-content').hidden = state !== 'editing';
  document.getElementById('scan-complete-summary').hidden = state === 'editing';
  document.getElementById('scan-summary-text').textContent = text;
  document.getElementById('scan-panel-heading').textContent = state === 'editing'
    ? 'Choose what to scan'
    : state === 'running' ? 'Scan in progress' : state === 'needs-refresh' ? 'Scan required' : 'Scan complete';
  const canStartNextScan = state === 'complete' || state === 'needs-refresh';
  document.getElementById('new-scan').hidden = !canStartNextScan;
  document.getElementById('edit-scan-settings').hidden = !canStartNextScan;
}

function handleSourcePathsChanged() {
  persistPaths();
  if (!currentReport) return;
  const current = locationsInput.value.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
  scanInputsAreStale = reportIsStale || JSON.stringify(current) !== JSON.stringify(currentScanLocations);
  const planButton = document.getElementById('build-import-plan');
  planButton.disabled = scanInputsAreStale;
  const errorBox = document.getElementById('import-plan-error');
  errorBox.hidden = !scanInputsAreStale || reportIsStale;
  errorBox.textContent = scanInputsAreStale
    ? (reportIsStale ? 'The folder changed after organization. Run a new scan before building another plan.' : 'Source folders changed after this scan. Scan again before building an import plan.')
    : '';
  invalidatePlan();
}

function updateWorkflowMode() {
  const isImport = workflowMode.value === 'import';
  const isOrganize = workflowMode.value === 'organize';
  document.getElementById('destination-picker-controls').hidden = !isImport;
  document.getElementById('workflow-safety-badge').textContent = isOrganize
    ? dryRunOnly.checked ? 'DRY RUN ONLY' : 'APPLY AFTER REVIEW'
    : isImport ? 'IMPORT AFTER REVIEW' : 'SCAN ONLY';
  destinationControls.hidden = !isImport;
  document.getElementById('import-name-controls').hidden = !(isImport || isOrganize);
  document.getElementById('in-place-controls').hidden = !isOrganize;
  document.getElementById('import-plan-panel').hidden = !(isImport || isOrganize) || resultsSection.hidden;
  document.getElementById('plan-builder-actions').hidden = isOrganize;
  document.getElementById('plan-option-controls').hidden = !(isImport || isOrganize);
  document.getElementById('dry-run-option').hidden = !isOrganize;
  document.getElementById('build-import-plan').textContent = 'Build dry-run import plan';
  document.getElementById('plan-heading').textContent = isOrganize ? 'Review the folder organization plan' : 'Review the import plan';
  document.getElementById('plan-kicker').textContent = isOrganize ? 'IN-PLACE ORGANIZATION' : 'IMPORT PREVIEW';
  document.getElementById('import-name-title').textContent = isOrganize ? 'Organization label' : 'Import name';
  document.getElementById('import-name-help').textContent = isOrganize
    ? '· used as the camera folder when metadata is missing'
    : '· used when camera metadata is missing';
  document.querySelector('.plan-intro').textContent = isOrganize
    ? 'Preview organization by year/month/camera for photos, video, and audio; other files go to no-multimedia/format. Choose one keeper per exact-duplicate group. Duplicate extras will be tagged for review or planned for Trash.'
    : 'Photos, video, and audio go to year/month/camera. Documents and other files go to no-multimedia/format while preserving source subfolders. Matching sidecars stay beside their media. Exact duplicates are imported once; selected formats alone are considered for import and source cleanup.';
  document.querySelector('.auto-select-note').textContent = isOrganize
    ? 'Automatic keeper selection favors original-looking filenames and paths outside backup folders. Review or change every keeper choice before applying the plan.'
    : 'Automatic selection favors original-looking filenames and paths outside backup folders. Review or change every keeper choice before importing.';
  if (isImport && currentScanLocations.length === 1 && destinationInput.value === currentScanLocations[0] && lastExternalDestination) {
    destinationInput.value = lastExternalDestination;
  }
  if (isOrganize) {
    document.getElementById('in-place-source-label').textContent = currentScanLocations.length === 1
      ? `Files will be organized inside this folder: ${currentScanLocations[0]}`
      : 'Organizing requires exactly one scanned source folder. Select one folder and scan again.';
  }
  currentPlan = null;
  document.getElementById('import-plan-result').hidden = true;
  document.getElementById('plan-build-status').hidden = true;
  document.getElementById('import-plan-error').hidden = true;
  if (currentReport) {
    renderGroups();
    if ((isImport || isOrganize) && scanInputsAreStale && !reportIsStale) {
      const errorBox = document.getElementById('import-plan-error');
      errorBox.textContent = 'Source folders changed after this scan. Scan again before preparing a plan.';
      errorBox.hidden = false;
    } else if (isOrganize && !scanInputsAreStale) {
      if (autoSelectKeepers.checked) selectAutomaticKeepers();
      scheduleInPlacePlanBuild();
    }
  }
  persistPaths();
}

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
  const dotIndex = name.lastIndexOf('.');
  const extension = dotIndex > 0 && dotIndex < name.length - 1 ? name.slice(dotIndex + 1).toLowerCase() : '';
  return { name, parent: pieces.join('/') || normalized, extension };
}

function setBusy(isBusy) {
  scanButton.disabled = isBusy;
  scanButton.innerHTML = isBusy ? '<span class="button-icon">◌</span> Scanning…' : '<span class="button-icon">⌕</span> Start scan';
  statusBox.classList.toggle('is-processing', isBusy);
  statusBox.hidden = !isBusy;
}

function setOperationBusy(isBusy) {
  [
    'workflow-mode', 'locations', 'destination-path', 'import-name',
    'choose-source-folder', 'clear-source-folders', 'choose-destination-folder',
    'build-import-plan', 'execute-import', 'delete-after-import',
    'delete-duplicate-files', 'auto-select-keepers', 'dry-run-only', 'remember-paths'
  ].forEach(id => {
    const element = document.getElementById(id);
    if (element) element.disabled = isBusy;
  });
  document.querySelectorAll('#import-type-options input, #groups-list select').forEach(element => {
    element.disabled = isBusy;
  });
  scanButton.disabled = isBusy;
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
  currentPlan = null;
  preferredFilesByGroup = {};
  currentScanLocations = locations.slice();
  if (workflowMode.value === 'organize') {
    document.getElementById('in-place-source-label').textContent = locations.length === 1
      ? `Files will be organized inside this folder: ${locations[0]}`
      : 'Organizing requires exactly one scanned source folder. Select one folder and scan again.';
  }
  reportIsStale = false;
  scanInputsAreStale = false;
  document.getElementById('build-import-plan').disabled = false;
  document.getElementById('import-plan-result').hidden = true;
  document.getElementById('import-plan-error').hidden = true;
  resultsSection.hidden = true;
  persistPaths();
  showScanSummary(`Scanning ${locations.length} selected location${locations.length === 1 ? '' : 's'}…`, 'running');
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
    showScanSummary('', 'editing');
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
      showScanSummary('', 'editing');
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
    showScanSummary('', 'editing');
    setStatus('Could not load scan results', error.message, 0);
    statusBox.hidden = false;
  }
}

function renderReport(report) {
  resultsSection.hidden = false;
  reportIsStale = false;
  showScanSummary(`Scan complete · ${Number(report.scan.files_scanned).toLocaleString()} files · ${currentScanLocations.join(', ')}`);
  document.getElementById('import-plan-panel').hidden = !['import', 'organize'].includes(workflowMode.value);
  const scannedPathsMatch = JSON.stringify(
    locationsInput.value.split(/\r?\n/).map(path => path.trim()).filter(Boolean)
  ) === JSON.stringify(currentScanLocations);
  scanInputsAreStale = reportIsStale || !scannedPathsMatch;
  document.getElementById('build-import-plan').disabled = scanInputsAreStale;
  if (scanInputsAreStale) {
    const errorBox = document.getElementById('import-plan-error');
    errorBox.textContent = 'Source folders changed during the scan. Scan again before preparing a plan.';
    errorBox.hidden = reportIsStale;
  }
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
  renderImportTypeOptions(scan.file_types || []);
  renderGroups();
  renderIssues(scan);
  if (workflowMode.value === 'organize' && !scanInputsAreStale) {
    if (autoSelectKeepers.checked) selectAutomaticKeepers();
    scheduleInPlacePlanBuild();
  }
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
  const skippedSources = new Set((currentPlan?.skipped_duplicate_sources || []).map(entry => entry.source));
  const importedSources = new Set((currentPlan?.items || []).map(entry => entry.source));
  const selectedFormats = new Set([...document.querySelectorAll('#import-type-options input:checked')].map(input => input.value));
  visible.forEach((group, visibleIndex) => groupsList.appendChild(makeGroupCard(group, visibleIndex + 1, skippedSources, importedSources, selectedFormats)));
}

function renderImportTypeOptions(fileTypes) {
  const container = document.getElementById('import-type-options');
  container.replaceChildren();
  fileTypes.forEach(item => {
    const label = document.createElement('label');
    label.className = 'import-type-option';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = item.extension;
    checkbox.checked = true;
    checkbox.addEventListener('change', () => {
      invalidatePlan();
    });
    const name = document.createElement('span');
    name.textContent = item.extension === '(no extension)' ? item.extension : item.extension.toUpperCase();
    const count = document.createElement('small');
    count.textContent = `${item.count}`;
    label.append(checkbox, name, count);
    container.appendChild(label);
  });
}

function makeGroupCard(group, visibleNumber, skippedSources, importedSources, selectedFormats) {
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

  const preferredRow = document.createElement('label');
  preferredRow.className = 'preferred-copy-row';
  const preferredLabel = document.createElement('span');
  preferredLabel.textContent = workflowMode.value === 'organize' ? 'Keep this copy' : 'Import this copy';
  const preferredSelect = document.createElement('select');
  preferredSelect.setAttribute('aria-label', workflowMode.value === 'organize' ? 'Choose which copy to keep' : 'Choose the copy to import');
  group.files.forEach((path, index) => {
    const parts = fileParts(path);
    const option = new Option(`${parts.name} — ${parts.parent}`, String(index));
    preferredSelect.add(option);
  });
  preferredSelect.value = String(preferredFilesByGroup[group.originalIndex] || 0);
  preferredSelect.addEventListener('change', () => {
    autoSelectKeepers.checked = false;
    preferredFilesByGroup[group.originalIndex] = Number(preferredSelect.value);
    invalidatePlan();
  });
  preferredRow.append(preferredLabel, preferredSelect);
  if (['import', 'organize'].includes(workflowMode.value)) card.appendChild(preferredRow);

  const fileCards = document.createElement('div');
  fileCards.className = 'file-cards';
  group.files.forEach((path, fileIndex) => {
    const fileCard = makeFileCard(path, group, fileIndex);
    const skipped = skippedSources.has(path);
    const imported = importedSources.has(path);
    const formatIncluded = selectedFormats.has(fileParts(path).extension || '(no extension)');
    const rememberedIndex = preferredFilesByGroup[group.originalIndex] ?? 0;
    const preferredIndex = Number.isInteger(rememberedIndex) && rememberedIndex >= 0 && rememberedIndex < group.files.length
      ? rememberedIndex : 0;
    const preferred = fileIndex === preferredIndex;
    const planningWorkflow = ['import', 'organize'].includes(workflowMode.value);
    if (planningWorkflow && skipped) {
      fileCard.classList.add('is-skipped-duplicate');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge';
      if (currentPlan.mode === 'organize-in-place' || currentPlan.mode === 'organize-copy') {
        badge.textContent = currentPlan.delete_duplicates
          ? 'DUPLICATE · TRASH AFTER VERIFY'
          : currentPlan.mode === 'organize-copy' ? 'DUPLICATE · COPY TAGGED' : 'DUPLICATE · TAGGED FOR REVIEW';
      } else {
        badge.textContent = currentPlan.delete_after_import ? 'DUPLICATE · TRASH AFTER VERIFY' : 'DUPLICATE · NOT IMPORTED';
      }
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (planningWorkflow && imported) {
      fileCard.classList.add('is-import-keeper');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge keeper';
      badge.textContent = workflowMode.value === 'organize' ? 'KEEPER' : 'IMPORT KEEPER';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (planningWorkflow && !preferred) {
      fileCard.classList.add('is-skipped-duplicate');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge';
      badge.textContent = formatIncluded ? 'DUPLICATE · NOT IN PLAN' : 'DUPLICATE · FORMAT EXCLUDED';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (planningWorkflow && !formatIncluded) {
      fileCard.classList.add('is-format-excluded');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge excluded';
      badge.textContent = 'FORMAT EXCLUDED · SOURCE STAYS';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (planningWorkflow && preferred && !currentPlan) {
      fileCard.classList.add('is-import-keeper');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge keeper';
      badge.textContent = workflowMode.value === 'organize' ? 'PREFERRED KEEPER' : 'PREFERRED COPY';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    }
    fileCards.appendChild(fileCard);
  });
  card.appendChild(fileCards);
  return card;
}

async function buildImportPlan() {
  const errorBox = document.getElementById('import-plan-error');
  errorBox.hidden = true;
  if (!activeScanId || !currentReport) return;
  if (scanInputsAreStale) {
    errorBox.textContent = reportIsStale
      ? 'The folder changed after organization. Run a new scan before building another plan.'
      : 'Source folders changed after this scan. Scan again before building an import plan.';
    errorBox.hidden = false;
    return;
  }
  const isOrganize = workflowMode.value === 'organize';
  const sourceLocations = locationsInput.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (isOrganize && sourceLocations.length !== 1) {
    errorBox.textContent = 'Organizing requires exactly one scanned source folder. Select one folder and scan again.';
    errorBox.hidden = false;
    return;
  }
  if (!isOrganize && !destinationInput.value.trim()) {
    errorBox.textContent = 'Choose a destination folder first.';
    errorBox.hidden = false;
    destinationInput.focus();
    return;
  }
  const extensions = [...document.querySelectorAll('#import-type-options input:checked')].map(input => input.value);
  if (!extensions.length) {
    errorBox.textContent = 'Select at least one file type to include.';
    errorBox.hidden = false;
    return;
  }
  if (autoSelectKeepers.checked) selectAutomaticKeepers();
  const preferredFiles = {};
  currentReport.duplicates.groups.forEach((group, groupIndex) => {
    const rememberedIndex = preferredFilesByGroup[groupIndex] ?? 0;
    const selectedIndex = Number.isInteger(rememberedIndex) && rememberedIndex >= 0 && rememberedIndex < group.files.length
      ? rememberedIndex : 0;
    const selectedExtension = fileParts(group.files[selectedIndex]).extension || '(no extension)';
    const eligibleIndex = group.files.findIndex(path => extensions.includes(fileParts(path).extension || '(no extension)'));
    if (eligibleIndex >= 0) {
      preferredFiles[groupIndex] = extensions.includes(selectedExtension) ? selectedIndex : eligibleIndex;
    }
  });

  const button = isOrganize ? null : document.getElementById('build-import-plan');
  const buildStatus = document.getElementById('plan-build-status');
  if (button) {
    button.disabled = true;
    button.textContent = 'Building plan…';
  }
  buildStatus.hidden = false;
  buildStatus.textContent = isOrganize ? 'Preparing the in-place organization plan…' : 'Preparing the import plan…';
  try {
    const requestBody = isOrganize
      ? {
          source: sourceLocations[0],
          extensions,
          preferred_files: preferredFiles,
          delete_duplicates: document.getElementById('delete-duplicate-files').checked,
          import_name: importNameInput.value.trim()
        }
      : {
          destination: destinationInput.value.trim(),
          extensions,
          preferred_files: preferredFiles,
          delete_after_import: document.getElementById('delete-after-import').checked,
          import_name: importNameInput.value.trim()
        };
    const response = await fetch(`/api/scans/${activeScanId}/${isOrganize ? 'organization-plan' : 'import-plan'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not build the import plan');
    currentPlan = data;
    renderImportPlan(data);
    renderGroups();
    buildStatus.hidden = true;
    persistPaths();
  } catch (error) {
    buildStatus.hidden = true;
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'Build dry-run import plan';
    }
  }
}

function selectAutomaticKeepers() {
  if (!currentReport) return;
  const extensions = new Set([...document.querySelectorAll('#import-type-options input:checked')].map(input => input.value));
  const duplicateSuffix = /(?:\s+copy(?:\s*\d+)?|\s+duplicate(?:\s*\d+)?|\s*\(\d+\))$/i;
  const backupPath = /(?:^|[\\/])(?:backup|backups|copy|copies|duplicate|duplicates|mirror|mirrors)(?:[\\/]|$)/i;
  currentReport.duplicates.groups.forEach((group, groupIndex) => {
    const choices = group.files.map((path, index) => ({ path, index }))
      .filter(choice => extensions.has(fileParts(choice.path).extension || '(no extension)'));
    if (!choices.length) return;
    choices.sort((left, right) => {
      const score = path => {
        const { name, parent } = fileParts(path);
        const depth = parent.split(/[\\/]/).filter(Boolean).length;
        return (duplicateSuffix.test(name) ? 1000 : 0) + (backupPath.test(parent) ? 100 : 0) + depth;
      };
      return score(left.path) - score(right.path) || left.path.localeCompare(right.path);
    });
    preferredFilesByGroup[groupIndex] = choices[0].index;
  });
  renderGroups();
}

function renderImportPlan(plan) {
  const isOrganization = plan.mode === 'organize-in-place' || plan.mode === 'organize-copy';
  const isInPlace = plan.mode === 'organize-in-place';
  const result = document.getElementById('import-plan-result');
  result.hidden = false;
  document.getElementById('plan-heading').textContent = isOrganization
    ? (isInPlace ? 'Review the in-place organization plan' : 'Review the organized copy plan')
    : 'Review the import plan';
  document.getElementById('plan-kicker').textContent = isInPlace ? 'IN-PLACE ORGANIZATION' : isOrganization ? 'ORGANIZED COPY PREVIEW' : 'IMPORT PREVIEW';
  document.getElementById('plan-files-label').textContent = isOrganization ? 'FILES TO ORGANIZE' : 'FILES TO IMPORT';
  document.getElementById('plan-duplicates-label').textContent = isOrganization ? 'DUPLICATE EXTRAS' : 'EXACT DUPLICATES SKIPPED';
  document.getElementById('plan-files').textContent = `${plan.files_to_import.toLocaleString()} · ${formatBytes(plan.bytes_to_import)}`;
  document.getElementById('plan-duplicates').textContent = plan.duplicate_sources_avoided.toLocaleString();
  document.getElementById('plan-filtered').textContent = plan.filtered_out_files.toLocaleString();
  const conflictLabel = document.getElementById('plan-conflicts');
  conflictLabel.textContent = plan.destination_conflicts.toLocaleString();
  conflictLabel.classList.toggle('has-conflicts', plan.destination_conflicts > 0);
  document.getElementById('plan-destination-label').textContent = isInPlace
    ? `Organizing inside: ${plan.source}`
    : `Destination: ${plan.destination}`;
  const alreadyPresent = isInPlace ? plan.already_organized : plan.items.filter(item => item.destination_already_verified).length;
  document.getElementById('plan-existing-summary').textContent = isInPlace
    ? `${alreadyPresent.toLocaleString()} files are already in their planned location.`
    : `${alreadyPresent.toLocaleString()} destination files already exist with matching content and will count as verified copies.`;
  const executeButton = document.getElementById('execute-import');
  executeButton.disabled = (!dryRunOnly.checked && plan.destination_conflicts > 0) || plan.items.length === 0;
  executeButton.textContent = plan.destination_conflicts > 0
    ? (dryRunOnly.checked ? 'Run dry run' : 'Resolve destination conflicts first')
    : isInPlace ? (dryRunOnly.checked ? 'Run dry run' : 'Apply organization') : 'Import now';
  document.getElementById('import-execution-controls').hidden = plan.mode === 'organize-copy';
  document.getElementById('download-plan').hidden = isInPlace;
  document.getElementById('execution-help').textContent = isInPlace
    ? 'PhotoVault verifies planned files, stages moves safely, then verifies destinations before duplicate cleanup.'
    : 'Copies are verified before source cleanup.';
  document.getElementById('in-place-plan-note').hidden = !isOrganization;
  document.getElementById('in-place-plan-note').textContent = isInPlace
    ? dryRunOnly.checked
      ? 'Dry run only is enabled. Applying will report the planned changes without moving, renaming, or deleting files.'
      : 'Review the file list before applying. Progress is reported during verification, staging, organization, and duplicate cleanup.'
    : 'Dry run only: no files have been copied or sent to Trash. Applying this copy plan will report progress during verification, copying, and duplicate cleanup.';

  const trashSummary = document.getElementById('plan-trash-summary');
  const willTrash = Boolean(plan.delete_after_import || plan.delete_duplicates);
  trashSummary.hidden = !willTrash;
  trashSummary.textContent = willTrash
    ? 'Selected duplicate extras will go to system Trash after organized files pass verification.'
    : isOrganization
      ? 'Duplicate extras will be tagged and kept for review. No source files will be sent to Trash.'
      : 'Source files will remain in place after import.';

  const items = document.getElementById('plan-items');
  items.replaceChildren();
  const displayItems = plan.items.slice(0, 100);
  displayItems.forEach(item => {
    const row = document.createElement('li');
    row.className = item.destination_conflict ? 'plan-item conflict' : 'plan-item';
    const source = document.createElement('span');
    source.textContent = item.source;
    const destination = document.createElement('span');
    destination.textContent = item.destination
      ? `${item.destination} · ${item.action || item.metadata_source}`
      : `${item.action} · system Trash after verification`;
    row.append(source, destination);
    if (item.destination_conflict) {
      const conflict = document.createElement('strong');
      conflict.textContent = 'Destination already exists — will not overwrite';
      row.appendChild(conflict);
    } else if (item.destination_already_verified) {
      const existing = document.createElement('strong');
      existing.className = 'existing-copy-note';
      existing.textContent = 'Already present — content matches and will be reused';
      row.appendChild(existing);
    }
    items.appendChild(row);
  });
  document.getElementById('plan-items-details').open = false;
  document.getElementById('plan-items-note').textContent = plan.items.length > displayItems.length
    ? `Show ${plan.items.length.toLocaleString()} planned file operations · first ${displayItems.length} shown`
    : `Show ${plan.items.length.toLocaleString()} planned file operations`;
}

async function executeImport() {
  if (!currentPlan || !activeScanId) return;
  const isInPlace = currentPlan.mode === 'organize-in-place';
  const deletesSources = Boolean(currentPlan.delete_after_import);
  const deleteDuplicates = Boolean(currentPlan.delete_duplicates);
  const status = document.getElementById('import-execution-status');
  if (isInPlace && dryRunOnly.checked) {
    status.hidden = false;
    document.getElementById('execution-stage').textContent = 'Dry run complete';
    document.getElementById('execution-progress').value = 100;
    document.getElementById('execution-detail').textContent = `${currentPlan.files_to_organize.toLocaleString()} file operation(s) are planned. No files were changed.`;
    return;
  }
  if (isInPlace) {
    const trashCount = currentPlan.duplicate_extras_to_trash;
    const detail = deleteDuplicates
      ? `Duplicate files will be sent to the system Trash after the kept files are organized and verified (${trashCount} duplicate${trashCount === 1 ? '' : 's'}).`
      : 'Duplicate extras will be renamed with __DUPLICATE after the kept files are organized and verified.';
    if (!window.confirm(`Apply this in-place organization to ${currentPlan.files_to_organize} file(s) in ${currentPlan.source}? ${detail}`)) return;
  } else if (deletesSources && !window.confirm(`Import and verify ${currentPlan.files_to_import} file(s), then move ${currentPlan.source_trash_candidates.length} selected source file(s) to the system Trash?`)) return;
  else if (!deletesSources && !window.confirm(`Copy and verify ${currentPlan.files_to_import} file(s) into ${currentPlan.destination}?`)) return;
  const button = document.getElementById('execute-import');
  setOperationBusy(true);
  status.hidden = false;
  document.getElementById('execution-stage').textContent = isInPlace ? 'Organization is starting…' : 'Import is starting…';
  document.getElementById('execution-progress').value = 0;
  document.getElementById('execution-detail').textContent = isInPlace
    ? 'Verifying planned files before changes.'
    : 'Source files remain untouched until destination copies pass verification.';
  try {
    const response = await fetch(`/api/scans/${activeScanId}/${isInPlace ? 'organization-execution' : 'imports'}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan_id: currentPlan.plan_id, confirm_trash: isInPlace ? deleteDuplicates : deletesSources })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not start import');
    pollImport(data.import_id);
  } catch (error) {
    document.getElementById('execution-stage').textContent = 'Could not start operation';
    document.getElementById('execution-detail').textContent = error.message;
    setOperationBusy(false);
  }
}

async function pollImport(importId) {
  const status = document.getElementById('import-execution-status');
  try {
    const response = await fetch(`/api/imports/${importId}`, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not read import status');
    if (data.status === 'running') {
      const total = Number(data.total) || 0;
      document.getElementById('execution-stage').textContent = total
        ? `${data.stage || 'Working'} · ${Number(data.completed || 0).toLocaleString()} of ${total.toLocaleString()}`
        : (data.stage || 'Starting…');
      document.getElementById('execution-progress').value = total ? Math.round((data.completed / total) * 100) : 0;
      document.getElementById('execution-detail').textContent = data.current_path || 'Preparing the next step…';
      window.setTimeout(() => pollImport(importId), 900);
      return;
    }
    const button = document.getElementById('execute-import');
    if (data.status === 'failed') {
      setOperationBusy(false);
      document.getElementById('execution-stage').textContent = 'Operation stopped';
      document.getElementById('execution-progress').value = 0;
      document.getElementById('execution-detail').textContent = data.error;
      if (currentPlan && currentPlan.mode === 'organize-in-place') {
        reportIsStale = true;
        scanInputsAreStale = true;
        button.disabled = true;
        document.getElementById('build-import-plan').disabled = true;
        document.getElementById('import-plan-error').hidden = true;
        showScanSummary('Organization stopped · review the status, then start a new scan.', 'needs-refresh');
      }
      return;
    }
    const result = data.result;
    setOperationBusy(false);
    if (result.moved_files) {
      document.getElementById('execution-stage').textContent = 'Organization complete';
      document.getElementById('execution-progress').value = 100;
      document.getElementById('execution-detail').textContent = `Organized ${result.moved_files.length} file(s), tagged ${result.tagged_duplicates.length} duplicate(s), and sent ${result.trashed_duplicates.length} duplicate(s) to Trash. ${result.already_organized} file(s) were already in place.` +
        (result.trash_errors.length ? ` ${result.trash_errors.length} duplicate(s) could not be sent to Trash; review the recovery folder ${result.recovery_folder || ''}.` : '');
      document.getElementById('execution-detail').textContent += ' Run a new scan to refresh the results.';
      reportIsStale = true;
      scanInputsAreStale = true;
      button.disabled = true;
      document.getElementById('build-import-plan').disabled = true;
      document.getElementById('import-plan-error').hidden = true;
      showScanSummary('Organization complete · start a new scan to refresh the results.', 'needs-refresh');
    } else {
      document.getElementById('execution-stage').textContent = 'Import complete';
      document.getElementById('execution-progress').value = 100;
      document.getElementById('execution-detail').textContent = `Copied and verified ${result.copied_files.length} file(s); reused ${result.already_present.length} identical destination file(s). Moved ${result.trashed_sources.length} source file(s) to Trash; ${result.source_files_preserved} source file(s) remain.` +
        (result.trash_errors.length ? ` Trash could not accept ${result.trash_errors.length} file(s).` : '');
    }
  } catch (error) {
    document.getElementById('execution-stage').textContent = 'Could not read operation status';
    document.getElementById('execution-detail').textContent = error.message;
    setOperationBusy(false);
  }
}

function downloadPlan() {
  if (!currentPlan) return;
  const blob = new Blob([JSON.stringify(currentPlan, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `photovault-import-plan-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  const previewButton = document.createElement('button');
  previewButton.className = 'quick-preview-button';
  previewButton.type = 'button';
  previewButton.textContent = 'Preview';
  previewButton.setAttribute('aria-label', `Preview ${name}`);
  previewButton.addEventListener('click', () => openMediaPreview(path, extension, group.originalIndex, fileIndex));
  preview.appendChild(previewButton);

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

function openMediaPreview(name, extension, groupIndex, fileIndex) {
  const dialog = document.getElementById('media-preview-dialog');
  const content = document.getElementById('media-preview-content');
  content.replaceChildren();
  document.getElementById('media-preview-title').textContent = name;
  const mediaUrl = `/api/scans/${activeScanId}/groups/${groupIndex}/files/${fileIndex}/media`;
  if (VIDEO_EXTENSIONS.has(extension)) {
    const player = document.createElement('video');
    player.controls = true;
    player.autoplay = true;
    player.playsInline = true;
    player.src = mediaUrl;
    player.addEventListener('error', () => {
      player.remove();
      const message = document.createElement('p');
      message.className = 'preview-placeholder';
      message.textContent = 'This video codec cannot be played in the browser. Try a browser-supported MP4 or MOV copy.';
      content.appendChild(message);
    }, { once: true });
    content.appendChild(player);
  } else if (AUDIO_EXTENSIONS.has(extension)) {
    const player = document.createElement('audio');
    player.controls = true;
    player.autoplay = true;
    player.src = mediaUrl;
    content.appendChild(player);
  } else {
    const image = document.createElement('img');
    image.alt = `Preview of ${name}`;
    image.src = `/api/scans/${activeScanId}/groups/${groupIndex}/files/${fileIndex}/preview`;
    image.onerror = () => {
      image.remove();
      const message = document.createElement('p');
      message.className = 'preview-placeholder';
      message.textContent = RAW_EXTENSIONS.has(extension)
        ? 'No browser preview is available for this RAW file. Duplicate detection is unaffected.'
        : 'No browser preview is available for this file format.';
      content.appendChild(message);
    };
    content.appendChild(image);
  }
  dialog.showModal();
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

async function clearReport() {
  if (activeScanId) {
    try {
      const response = await fetch(`/api/scans/${activeScanId}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Could not clear the report');
    } catch (error) {
      window.alert(error.message);
      return;
    }
  }
  activeScanId = null;
  currentReport = null;
  currentPlan = null;
  preferredFilesByGroup = {};
  currentScanLocations = [];
  scanInputsAreStale = false;
  reportIsStale = false;
  resultsSection.hidden = true;
  groupsList.replaceChildren();
  formatFilter.replaceChildren(new Option('All formats', 'all'));
  sortFilter.value = 'largest';
  statusBox.hidden = true;
  setBusy(false);
  showScanSummary('', 'editing');
  locationsInput.focus();
}

scanButton.addEventListener('click', startScan);
formatFilter.addEventListener('change', renderGroups);
sortFilter.addEventListener('change', renderGroups);
document.getElementById('download-report').addEventListener('click', downloadReport);
document.getElementById('clear-report').addEventListener('click', clearReport);
document.getElementById('choose-source-folder').addEventListener('click', () => chooseFolder('source'));
document.getElementById('choose-destination-folder').addEventListener('click', () => chooseFolder('destination'));
document.getElementById('clear-source-folders').addEventListener('click', () => {
  locationsInput.value = '';
  locationsInput.dispatchEvent(new Event('input'));
});
document.getElementById('build-import-plan').addEventListener('click', buildImportPlan);
document.getElementById('download-plan').addEventListener('click', downloadPlan);
workflowMode.addEventListener('change', updateWorkflowMode);
document.getElementById('new-scan').addEventListener('click', startScan);
document.getElementById('edit-scan-settings').addEventListener('click', () => showScanSummary('', 'editing'));
autoSelectKeepers.addEventListener('change', () => {
  if (autoSelectKeepers.checked) selectAutomaticKeepers();
  else {
    preferredFilesByGroup = {};
    renderGroups();
  }
  invalidatePlan();
});
dryRunOnly.addEventListener('change', () => {
  if (workflowMode.value === 'organize') {
    document.getElementById('workflow-safety-badge').textContent = dryRunOnly.checked ? 'DRY RUN ONLY' : 'APPLY AFTER REVIEW';
  }
  if (currentPlan && currentPlan.mode === 'organize-in-place') renderImportPlan(currentPlan);
});
locationsInput.addEventListener('input', handleSourcePathsChanged);
destinationInput.addEventListener('input', () => {
  const currentSource = currentScanLocations.length === 1 ? currentScanLocations[0] : '';
  if (destinationInput.value.trim() && destinationInput.value.trim() !== currentSource) {
    lastExternalDestination = destinationInput.value;
  }
  persistPaths();
  invalidatePlan();
});
importNameInput.addEventListener('input', () => { persistPaths(); invalidatePlan(); });
document.getElementById('execute-import').addEventListener('click', executeImport);
document.getElementById('close-media-preview').addEventListener('click', () => document.getElementById('media-preview-dialog').close());
document.getElementById('media-preview-dialog').addEventListener('close', () => {
  document.getElementById('media-preview-content').replaceChildren();
});
document.getElementById('delete-after-import').addEventListener('change', invalidatePlan);
document.getElementById('delete-duplicate-files').addEventListener('change', invalidatePlan);
document.getElementById('remember-paths').addEventListener('change', persistPaths);
restorePaths();
updateWorkflowMode();
