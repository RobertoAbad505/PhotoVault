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
const RAW_EXTENSIONS = new Set(['3fr','arw','cr2','cr3','crw','dcr','dng','erf','fff','iiq','k25','kdc','mef','mos','mrw','nef','nrw','orf','pef','raf','raw','rw2','rwl','sr2','srf','x3f']);
const PATHS_STORAGE_KEY = 'photovault.dev.paths.v1';
let activeScanId = null;
let currentReport = null;
let currentPlan = null;
let preferredFilesByGroup = {};
let currentScanLocations = [];
let scanInputsAreStale = false;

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
    if (typeof saved.destination === 'string') destinationInput.value = saved.destination;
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
  if (currentReport && workflowMode.value === 'import') renderGroups();
}

function handleSourcePathsChanged() {
  persistPaths();
  if (!currentReport) return;
  const current = locationsInput.value.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
  scanInputsAreStale = JSON.stringify(current) !== JSON.stringify(currentScanLocations);
  const planButton = document.getElementById('build-import-plan');
  planButton.disabled = scanInputsAreStale;
  const errorBox = document.getElementById('import-plan-error');
  errorBox.hidden = !scanInputsAreStale;
  errorBox.textContent = scanInputsAreStale
    ? 'Source folders changed after this scan. Scan again before building an import plan.'
    : '';
  invalidatePlan();
}

function updateWorkflowMode() {
  const isImport = workflowMode.value === 'import';
  destinationControls.hidden = !isImport;
  document.getElementById('import-plan-panel').hidden = !isImport || resultsSection.hidden;
  currentPlan = null;
  document.getElementById('import-plan-result').hidden = true;
  document.getElementById('import-plan-error').hidden = true;
  if (currentReport) {
    renderGroups();
    if (isImport && scanInputsAreStale) {
      const errorBox = document.getElementById('import-plan-error');
      errorBox.textContent = 'Source folders changed after this scan. Scan again before building an import plan.';
      errorBox.hidden = false;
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
  scanInputsAreStale = false;
  document.getElementById('build-import-plan').disabled = false;
  document.getElementById('import-plan-result').hidden = true;
  document.getElementById('import-plan-error').hidden = true;
  resultsSection.hidden = true;
  persistPaths();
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
  document.getElementById('import-plan-panel').hidden = workflowMode.value !== 'import';
  const scannedPathsMatch = JSON.stringify(
    locationsInput.value.split(/\r?\n/).map(path => path.trim()).filter(Boolean)
  ) === JSON.stringify(currentScanLocations);
  scanInputsAreStale = !scannedPathsMatch;
  document.getElementById('build-import-plan').disabled = scanInputsAreStale;
  if (scanInputsAreStale) {
    const errorBox = document.getElementById('import-plan-error');
    errorBox.textContent = 'Source folders changed during the scan. Scan again before building an import plan.';
    errorBox.hidden = false;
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
  preferredLabel.textContent = 'Import this copy';
  const preferredSelect = document.createElement('select');
  preferredSelect.setAttribute('aria-label', 'Choose the copy to import');
  group.files.forEach((path, index) => {
    const parts = fileParts(path);
    const option = new Option(`${parts.name} — ${parts.parent}`, String(index));
    preferredSelect.add(option);
  });
  preferredSelect.value = String(preferredFilesByGroup[group.originalIndex] || 0);
  preferredSelect.addEventListener('change', () => {
    preferredFilesByGroup[group.originalIndex] = Number(preferredSelect.value);
    invalidatePlan();
  });
  preferredRow.append(preferredLabel, preferredSelect);
  if (workflowMode.value === 'import') card.appendChild(preferredRow);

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
    if (workflowMode.value === 'import' && skipped) {
      fileCard.classList.add('is-skipped-duplicate');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge';
      badge.textContent = currentPlan.delete_after_import ? 'DUPLICATE · TRASH AFTER VERIFY' : 'DUPLICATE · NOT IMPORTED';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (workflowMode.value === 'import' && imported) {
      fileCard.classList.add('is-import-keeper');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge keeper';
      badge.textContent = 'IMPORT KEEPER';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (workflowMode.value === 'import' && !preferred) {
      fileCard.classList.add('is-skipped-duplicate');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge';
      badge.textContent = formatIncluded ? 'DUPLICATE · NOT IN PLAN' : 'DUPLICATE · FORMAT EXCLUDED';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (workflowMode.value === 'import' && !formatIncluded) {
      fileCard.classList.add('is-format-excluded');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge excluded';
      badge.textContent = 'FORMAT EXCLUDED · SOURCE STAYS';
      fileCard.querySelector('.preview-wrap').appendChild(badge);
    } else if (workflowMode.value === 'import' && preferred && !currentPlan) {
      fileCard.classList.add('is-import-keeper');
      const badge = document.createElement('span');
      badge.className = 'duplicate-state-badge keeper';
      badge.textContent = 'PREFERRED COPY';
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
    errorBox.textContent = 'Source folders changed after this scan. Scan again before building an import plan.';
    errorBox.hidden = false;
    return;
  }
  if (!destinationInput.value.trim()) {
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

  const button = document.getElementById('build-import-plan');
  button.disabled = true;
  button.textContent = 'Building plan…';
  try {
    const response = await fetch(`/api/scans/${activeScanId}/import-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        destination: destinationInput.value.trim(),
        extensions,
        preferred_files: preferredFiles,
        delete_after_import: document.getElementById('delete-after-import').checked,
        import_name: importNameInput.value.trim()
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not build the import plan');
    currentPlan = data;
    renderImportPlan(data);
    renderGroups();
    persistPaths();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Build dry-run import plan';
  }
}

async function autoSelectPreferredCopies() {
  const autoButton = document.getElementById('auto-select-and-build');
  autoButton.disabled = true;
  autoButton.textContent = 'Selecting copies…';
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
  try {
    await buildImportPlan();
  } finally {
    autoButton.disabled = false;
    autoButton.textContent = 'Auto-select copies & build plan';
  }
}

function renderImportPlan(plan) {
  const result = document.getElementById('import-plan-result');
  result.hidden = false;
  document.getElementById('plan-files').textContent = `${plan.files_to_import.toLocaleString()} · ${formatBytes(plan.bytes_to_import)}`;
  document.getElementById('plan-duplicates').textContent = plan.duplicate_sources_avoided.toLocaleString();
  document.getElementById('plan-filtered').textContent = plan.filtered_out_files.toLocaleString();
  const conflictLabel = document.getElementById('plan-conflicts');
  conflictLabel.textContent = plan.destination_conflicts.toLocaleString();
  conflictLabel.classList.toggle('has-conflicts', plan.destination_conflicts > 0);
  document.getElementById('plan-destination-label').textContent = `Destination: ${plan.destination}`;
  const alreadyPresent = plan.items.filter(item => item.destination_already_verified).length;
  document.getElementById('plan-existing-summary').textContent = `${alreadyPresent.toLocaleString()} destination files already exist with matching content and will count as verified copies.`;
  const executeButton = document.getElementById('execute-import');
  executeButton.disabled = plan.destination_conflicts > 0 || plan.items.length === 0;
  executeButton.textContent = plan.destination_conflicts > 0 ? 'Resolve destination conflicts first' : 'Import now';

  const trashSummary = document.getElementById('plan-trash-summary');
  trashSummary.hidden = !plan.delete_after_import;
  trashSummary.textContent = plan.delete_after_import
    ? `${plan.source_trash_candidates.length.toLocaleString()} selected source files will be moved to the system Trash only after every destination copy and source duplicate passes verification.`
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
    destination.textContent = `${item.destination} · ${item.metadata_source}`;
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
  document.getElementById('plan-items-note').textContent = plan.items.length > displayItems.length
    ? `Showing first ${displayItems.length} of ${plan.items.length.toLocaleString()} planned files.`
    : `${plan.items.length.toLocaleString()} planned files.`;
}

async function executeImport() {
  if (!currentPlan || !activeScanId) return;
  const deletesSources = Boolean(currentPlan.delete_after_import);
  if (deletesSources && !window.confirm(`Import and verify ${currentPlan.files_to_import} file(s), then move ${currentPlan.source_trash_candidates.length} selected source file(s) to the system Trash?`)) return;
  if (!deletesSources && !window.confirm(`Copy and verify ${currentPlan.files_to_import} file(s) into ${currentPlan.destination}?`)) return;
  const button = document.getElementById('execute-import');
  const status = document.getElementById('import-execution-status');
  button.disabled = true;
  status.hidden = false;
  status.textContent = 'Import is running… source files remain untouched until all destination copies pass verification.';
  try {
    const response = await fetch(`/api/scans/${activeScanId}/imports`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan_id: currentPlan.plan_id, confirm_trash: deletesSources })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not start import');
    pollImport(data.import_id);
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
}

async function pollImport(importId) {
  const status = document.getElementById('import-execution-status');
  try {
    const response = await fetch(`/api/imports/${importId}`, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Could not read import status');
    if (data.status === 'running') {
      status.textContent = `${data.stage || 'Importing'}${data.total ? ` · ${data.completed} / ${data.total}` : ''}${data.current_path ? ` · ${data.current_path}` : ''}`;
      window.setTimeout(() => pollImport(importId), 900);
      return;
    }
    const button = document.getElementById('execute-import');
    button.disabled = false;
    if (data.status === 'failed') {
      status.textContent = `Import stopped: ${data.error}. Source cleanup did not start; inspect the destination before retrying.`;
      return;
    }
    const result = data.result;
    status.textContent = `Copied and verified ${result.copied_files.length} file(s); reused ${result.already_present.length} identical destination file(s). Moved ${result.trashed_sources.length} source file(s) to Trash; ${result.source_files_preserved} source file(s) remain.` +
      (result.trash_errors.length ? ` Trash could not accept ${result.trash_errors.length} file(s).` : '');
  } catch (error) {
    status.textContent = error.message;
    document.getElementById('execute-import').disabled = false;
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
  resultsSection.hidden = true;
  groupsList.replaceChildren();
  formatFilter.replaceChildren(new Option('All formats', 'all'));
  sortFilter.value = 'largest';
  statusBox.hidden = true;
  setBusy(false);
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
document.getElementById('auto-select-and-build').addEventListener('click', autoSelectPreferredCopies);
document.getElementById('download-plan').addEventListener('click', downloadPlan);
workflowMode.addEventListener('change', updateWorkflowMode);
locationsInput.addEventListener('input', handleSourcePathsChanged);
destinationInput.addEventListener('input', () => {
  persistPaths();
  invalidatePlan();
});
importNameInput.addEventListener('input', () => { persistPaths(); invalidatePlan(); });
document.getElementById('execute-import').addEventListener('click', executeImport);
document.getElementById('delete-after-import').addEventListener('change', invalidatePlan);
document.getElementById('remember-paths').addEventListener('change', persistPaths);
restorePaths();
updateWorkflowMode();
