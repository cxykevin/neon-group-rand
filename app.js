(() => {
  'use strict';
  const KEY = 'neon-group-engine-v1';
  const $ = (selector) => document.querySelector(selector);
  const els = { setup: $('#setup-page'), board: $('#board-page'), count: $('#group-count'), roster: $('#roster-input'), preview: $('#preview'), participantCount: $('#participant-count'), error: $('#setup-error'), groups: $('#groups-grid'), unassigned: $('#unassigned-panel'), toast: $('#toast'), spark: $('#spark-layer'), ttsBaseUrl: $('#tts-base-url'), ttsApiKey: $('#tts-api-key'), ttsModel: $('#tts-model'), ttsVoice: $('#tts-voice') };
  let state = { version: 1, groupCount: 4, participants: [], groups: [], unassigned: [], page: 'setup' };
  let draggedId = null;
  let pointerDrag = null;
  let assigning = false;
  let stopAssigning = false;
  let overlayTimer = null;
  let ttsUnlocked = false;
  const ttsCache = new Map();
  const ttsAudioCache = new Map();
  let ttsLogTimer = null;
  const TTS_DB = 'neon-tts-cache';
  const TTS_STORE = 'audio';
  let ttsConfig = { baseUrl: '', apiKey: '', model: 'azure-tts', voice: 'zh-CN-XiaoxiaoNeural' };
  let warmupStopped = false;
  let warmupTimer = null;
  let pendingUrlConfig = null;

  function makeId() { return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
  function parseNames(raw) {
    const lines = String(raw || '').split(/\r?\n/);
    const values = [];
    lines.forEach((line) => {
      const cells = line.includes('\t') ? line.split('\t') : line.split(/[,，]/);
      cells.forEach((cell) => { const name = cell.trim(); if (name) values.push(name); });
    });
    const first = values[0] ? values[0].toLowerCase() : '';
    const headers = ['姓名', '名字', 'name', 'names', '参与者', '名单', 'student', '学生'];
    if (headers.includes(first)) values.shift();
    const seen = new Set();
    return values.filter((name) => { const key = name.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
  }
  function participantsFromNames(names) { return names.map((name) => ({ id: makeId(), name })); }
  function save() { localStorage.setItem(KEY, JSON.stringify({ ...state, ttsConfig })); }
  function readTTSConfig() {
    ttsConfig = { ...ttsConfig, ...(JSON.parse(localStorage.getItem(KEY) || '{}').ttsConfig || {}) };
    if (els.ttsBaseUrl) els.ttsBaseUrl.value = ttsConfig.baseUrl || 'https://ai.furry.vg';
    if (els.ttsApiKey) els.ttsApiKey.value = ttsConfig.apiKey || '';
    if (els.ttsModel) els.ttsModel.value = ttsConfig.model || 'azure-tts';
    if (els.ttsVoice) els.ttsVoice.value = ttsConfig.voice || 'zh-CN-XiaoxiaoNeural';
  }
  function openTTSDB() { return new Promise((resolve, reject) => { const request = indexedDB.open(TTS_DB, 1); request.onupgradeneeded = () => request.result.createObjectStore(TTS_STORE); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
  async function getCachedAudio(key) { const db = await openTTSDB(); return new Promise((resolve) => { const request = db.transaction(TTS_STORE).objectStore(TTS_STORE).get(key); request.onsuccess = () => resolve(request.result || null); request.onerror = () => resolve(null); }); }
  async function putCachedAudio(key, blob) { const db = await openTTSDB(); return new Promise((resolve, reject) => { const request = db.transaction(TTS_STORE, 'readwrite').objectStore(TTS_STORE).put(blob, key); request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); }); }
  function ttsKey(text) { return [ttsConfig.baseUrl, ttsConfig.model, ttsConfig.voice, text].join('|'); }
  function decodeBase64(value) {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  function encodeBase64(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function readUrlConfig() {
    const encoded = new URLSearchParams(window.location.search).get('s');
    if (!encoded) return null;
    try {
      const config = JSON.parse(decodeBase64(encoded));
      return config && typeof config === 'object' ? config : null;
    } catch (error) {
      console.warn('Invalid s parameter:', error);
      return null;
    }
  }
  function gen_url() {
    const config = { roster: els.roster.value, groupCount: Number(els.count.value), baseUrl: els.ttsBaseUrl.value.trim(), apiKey: els.ttsApiKey.value.trim(), model: els.ttsModel.value.trim(), voice: els.ttsVoice.value.trim() };
    return window.location.origin + window.location.pathname + '?s=' + encodeBase64(JSON.stringify(config));
  }
  window.gen_url = gen_url;
  function applyUrlConfig() {
    if (!pendingUrlConfig) return;
    const config = pendingUrlConfig;
    if (config.groupCount >= 2 && config.groupCount <= 24) els.count.value = Math.round(config.groupCount);
    if (config.roster) els.roster.value = config.roster;
    if (config.baseUrl !== null && config.baseUrl !== undefined) els.ttsBaseUrl.value = config.baseUrl;
    if (config.apiKey !== null && config.apiKey !== undefined) els.ttsApiKey.value = config.apiKey;
    if (config.model !== null && config.model !== undefined) els.ttsModel.value = config.model;
    if (config.voice !== null && config.voice !== undefined) els.ttsVoice.value = config.voice;
    pendingUrlConfig = null;
    updatePreview();
  }
  function load() {
    try { const saved = JSON.parse(localStorage.getItem(KEY)); if (!saved || !Array.isArray(saved.participants)) return;
      state = { ...state, ...saved, groupCount: Math.max(2, Math.min(24, Number(saved.groupCount) || 4)) };
      reconcile();
    } catch (_) { localStorage.removeItem(KEY); }
  }
  function reconcile() {
    const valid = new Set(state.participants.map((p) => p.id));
    state.groups = Array.from({ length: state.groupCount }, (_, i) => Array.isArray(state.groups?.[i]) ? state.groups[i].filter((id) => valid.has(id)) : []);
    const used = new Set(state.groups.flat());
    state.unassigned = (Array.isArray(state.unassigned) ? state.unassigned : []).filter((id) => valid.has(id) && !used.has(id));
    state.participants.forEach((p) => { if (!used.has(p.id) && !state.unassigned.includes(p.id)) state.unassigned.push(p.id); });
  }
  function showPage(page) {
    state.page = page; els.setup.classList.toggle('active-page', page === 'setup'); els.board.classList.toggle('active-page', page === 'board');
    document.querySelectorAll('.step').forEach((el) => el.classList.toggle('active', el.dataset.step === page));
    if (page === 'setup') {
      els.count.value = state.groupCount;
      els.roster.value = state.participants.map((p) => p.name).join('\n');
      applyUrlConfig();
      updatePreview();
    } else renderBoard();
    save(); window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function updatePreview() { const names = parseNames(els.roster.value); els.participantCount.textContent = names.length + ' 位参与者'; els.preview.innerHTML = names.length ? names.slice(0, 16).map((n) => '<span>' + escapeHtml(n) + '</span>').join('') + (names.length > 16 ? '<span>+' + (names.length - 16) + '</span>' : '') : '<span class="preview-empty">等待名单输入…</span>'; }
  function escapeHtml(text) { return text.replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char])); }
  function start() {
    const count = Math.round(Number(els.count.value)); const names = parseNames(els.roster.value); els.error.textContent = '';
    if (!Number.isFinite(count) || count < 2 || count > 24) { els.error.textContent = '请输入 2–24 之间的组数。'; return; }
    if (!names.length) { els.error.textContent = '请先粘贴或输入至少一位参与者。'; return; }
    state = { version: 1, groupCount: count, participants: participantsFromNames(names), groups: Array.from({ length: count }, () => []), unassigned: [], page: 'board' };
    ttsConfig = { baseUrl: els.ttsBaseUrl.value.trim().replace(/\/$/, ''), apiKey: els.ttsApiKey.value.trim(), model: els.ttsModel.value.trim() || 'azure-tts', voice: els.ttsVoice.value.trim() || 'zh-CN-XiaoxiaoNeural' };
    if (!ttsConfig.baseUrl || !ttsConfig.apiKey) { els.error.textContent = '请填写云 TTS Base URL 和 API Key。'; return; }
    state.unassigned = state.participants.map((p) => p.id); save(); showPage('board'); prepareTTS(); toast('分组任务已创建');
  }
  function person(id) { return state.participants.find((p) => p.id === id); }
  function listFor(id) { if (id === 'unassigned') return state.unassigned; return state.groups[Number(id)]; }
  function removeId(id) { state.unassigned = state.unassigned.filter((x) => x !== id); state.groups = state.groups.map((list) => list.filter((x) => x !== id)); }
  function move(id, target, index) { if (!person(id)) return; removeId(id); const list = listFor(target); list.splice(Math.max(0, Math.min(index, list.length)), 0, id); save(); renderBoard(); }
  function insertionIndex(list, event) {
    const cards = [...list.querySelectorAll('.participant-card:not(.dragging)')];
    const before = cards.find((card) => event.clientY < card.getBoundingClientRect().top + card.offsetHeight / 2);
    return before ? cards.indexOf(before) : cards.length;
  }
  function card(id, index, listId) { const p = person(id); const leader = listId !== 'unassigned' && index === 0; return '<div class="participant-card' + (leader ? ' group-leader' : '') + '" tabindex="0" data-id="' + id + '" data-index="' + index + '"><span class="card-name">' + escapeHtml(p.name) + '</span>' + (leader ? '<span class="leader-badge">组长</span>' : '') + '<span class="card-index">' + String(index + 1).padStart(2, '0') + '</span></div>'; }
  function renderList(listId, list) { return '<div class="card-list" data-list="' + listId + '" data-dropzone="true">' + (list.length ? list.map((id, i) => card(id, i, listId)).join('') : '<div class="empty-list">DROP HERE<br />等待成员</div>') + '</div>'; }
  function renderBoard() {
    reconcile(); const assigned = state.groups.reduce((sum, list) => sum + list.length, 0); const total = state.participants.length;
    $('#total-count').textContent = total; $('#assigned-count').textContent = assigned; $('#remaining-count').textContent = state.unassigned.length; $('#progress-bar').style.width = (total ? assigned / total * 100 : 0) + '%';
    els.groups.innerHTML = state.groups.map((list, i) => '<article class="group-column"><div class="group-header"><span class="group-title">GROUP ' + String(i + 1).padStart(2, '0') + '</span><span class="group-size">' + list.length + ' MEMBERS</span></div>' + renderList(String(i), list) + '</article>').join('');
    els.unassigned.innerHTML = '<div class="unassigned-header"><div><h2>未分组</h2><small>' + state.unassigned.length + ' REMAINING</small></div><div class="quick-actions"><button id="add-one" ' + (state.unassigned.length || assigning ? '' : 'disabled') + '>随机分组</button><button id="add-all" ' + (state.unassigned.length || assigning ? '' : 'disabled') + '>' + (assigning ? '停止分组' : '一键分组') + '</button></div></div>' + renderList('unassigned', state.unassigned);
    bindGroupWheel();
    bindBoardEvents();
  }
  function bindGroupWheel() {
    const viewport = document.querySelector('.groups-viewport');
    if (!viewport || viewport.dataset.wheelBound) return;
    viewport.dataset.wheelBound = 'true';
    viewport.addEventListener('wheel', (event) => {
      if (viewport.scrollWidth <= viewport.clientWidth) return;
      const distance = event.deltaY || event.deltaX;
      if (!distance) return;
      event.preventDefault();
      viewport.scrollLeft += distance;
    }, { passive: false });
  }
  function bindBoardEvents() {
    document.querySelectorAll('.participant-card').forEach((el) => {
      el.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        pointerDrag = { id: el.dataset.id, el, startX: event.clientX, startY: event.clientY, ghost: null, zone: null };
      });
    });
    function trackMouse(event) {
      if (!pointerDrag) return;
      const drag = pointerDrag;
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < 8) return;
      if (!drag.ghost) {
        drag.ghost = drag.el.cloneNode(true);
        drag.ghost.classList.add('drag-ghost');
        drag.ghost.style.width = drag.el.getBoundingClientRect().width + 'px';
        document.body.appendChild(drag.ghost);
        drag.el.classList.add('dragging');
      }
      drag.ghost.style.left = (event.clientX + 12) + 'px';
      drag.ghost.style.top = (event.clientY + 12) + 'px';
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const zone = hit?.closest?.('[data-dropzone]');
      if (drag.zone && drag.zone !== zone) drag.zone.classList.remove('drop-active');
      drag.zone = zone;
      zone?.classList.add('drop-active');
      event.preventDefault();
    }
    document.addEventListener('mousemove', trackMouse);
    document.addEventListener('mouseup', (event) => finishPointerDrag(event));
    function finishPointerDrag(event) {
      if (!pointerDrag) return;
      const drag = pointerDrag;
      const zone = drag.zone;
      if (drag.ghost) drag.ghost.remove();
      drag.el.classList.remove('dragging');
      zone?.classList.remove('drop-active');
      pointerDrag = null;
      if (zone && person(drag.id) && listFor(zone.dataset.list)) {
        move(drag.id, zone.dataset.list, insertionIndex(zone, event));
        toast('已调整队伍');
      }
    }
    $('#add-one').addEventListener('click', assignOne);
    $('#add-all').addEventListener('click', () => assigning ? stopAutoAssign() : assignAll());
  }
  function chooseDestination(id) { const options = ['unassigned'].concat(state.groups.map((_, i) => String(i))); const destination = window.prompt('移动到：' + options.map((x) => x === 'unassigned' ? '未分组' : '第 ' + (Number(x) + 1) + ' 组').join(' / '), '1'); if (destination === null) return; const target = destination === '未分组' ? 'unassigned' : String(Math.max(1, Math.min(state.groupCount, Number(destination))) - 1); if (target !== 'unassigned' && !state.groups[Number(target)]) return; move(id, target, listFor(target).length); }
  function pickGroup() {
    const min = Math.min(...state.groups.map((list) => list.length));
    const choices = state.groups.map((list, i) => list.length === min ? i : -1).filter((i) => i >= 0);
    return choices[Math.floor(Math.random() * choices.length)];
  }
  function unlockTTS() {
    if (!('speechSynthesis' in window) || ttsUnlocked) return;
    ttsUnlocked = true;
    const voices = window.speechSynthesis.getVoices();
    window.speechSynthesis.cancel();
    if (voices.length) {
      const warmup = new SpeechSynthesisUtterance('');
      warmup.volume = 0;
      warmup.voice = voices.find((voice) => voice.lang.toLowerCase().startsWith('zh')) || voices[0];
      window.speechSynthesis.speak(warmup);
    }
  }
  function logTTS(message) {
    const status = $('#tts-status');
    if (!status) return;
    status.textContent = message;
    status.classList.add('active');
    clearTimeout(ttsLogTimer);
    ttsLogTimer = setTimeout(() => status.classList.remove('active'), 1200);
  }
  function ttsTasks() {
    const tasks = [];
    for (let i = 1; i <= state.groupCount; i++) tasks.push('第 ' + i + ' 组');
    state.participants.forEach((p) => tasks.push(p.name));
    return tasks;
  }
  async function restoreTTSCache() {
    if (!('indexedDB' in window) || !ttsConfig.baseUrl || !ttsConfig.model || !ttsConfig.voice) {
      logTTS('等待名单确认');
      return;
    }
    const tasks = ttsTasks();
    if (!tasks.length) { logTTS('暂无可恢复的 TTS 缓存'); return; }
    let loaded = 0;
    const total = tasks.length;
    const bar = $('#tts-progress-bar');
    const label = $('#tts-progress-text');
    logTTS('正在加载 IndexedDB TTS 缓存 0/' + total);
    await Promise.all(tasks.map(async (text) => {
      try {
        const blob = await getCachedAudio(ttsKey(text));
        if (blob) { ttsAudioCache.set(ttsKey(text), blob); loaded++; }
      } catch (_) {}
      const percent = Math.round((loaded / total) * 100);
      if (bar) bar.style.width = percent + '%';
      if (label) label.textContent = loaded + '/' + total;
    }));
    logTTS('已加载 IndexedDB 缓存 ' + loaded + '/' + total + ' 条');
  }
  async function synthesizeAudio(text) {
    const key = ttsKey(text);
    if (ttsAudioCache.has(key)) return ttsAudioCache.get(key);
    const cached = await getCachedAudio(key);
    if (cached) { ttsAudioCache.set(key, cached); return cached; }
    const endpoint = ttsConfig.baseUrl.replace(/\/$/, '') + (ttsConfig.baseUrl.endsWith('/v1') ? '/audio/speech' : '/v1/audio/speech');
    const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + ttsConfig.apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: ttsConfig.model, input: text, voice: ttsConfig.voice, response_format: 'mp3', speed: 1, volume: 1, pitch: 0 }) });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + (await response.text()).slice(0, 120));
    const blob = await response.blob();
    await putCachedAudio(key, blob);
    ttsAudioCache.set(key, blob);
    return blob;
  }
  async function prepareTTS() {
    if (!ttsConfig.baseUrl || !ttsConfig.apiKey) { logTTS('请先填写云 TTS 配置'); return; }
    const tasks = [];
    for (let i = 1; i <= state.groupCount; i++) tasks.push('第 ' + i + ' 组');
    state.participants.forEach((p) => tasks.push(p.name));
    warmupStopped = false;
    const total = tasks.length;
    logTTS('云 TTS 预合成开始 0/' + total);
    for (let index = 0; index < total && !warmupStopped; index++) {
      const text = tasks[index];
      try { await synthesizeAudio(text); } catch (error) { logTTS('预合成失败：' + text + '（' + error.message + '）'); continue; }
      const percent = Math.round((index + 1) / total * 100);
      const bar = $('#tts-progress-bar'); const label = $('#tts-progress-text');
      if (bar) bar.style.width = percent + '%';
      if (label) label.textContent = percent + '%';
      logTTS('云 TTS 已缓存 ' + (index + 1) + '/' + total + '：' + text);
    }
    if (warmupStopped) logTTS('云 TTS 预合成已停止');
    else logTTS('云 TTS 预合成完成 ' + total + '/' + total);
  }
  function stopWarmup() {
    if (warmupStopped) return;
    warmupStopped = true;
    clearTimeout(warmupTimer);
    window.speechSynthesis?.cancel();
    logTTS('TTS 静音预热已停止');
  }
  let currentAudio = null;
  let currentAudioUrl = null;
  let playbackQueue = Promise.resolve();
  function getAudioElement() {
    if (currentAudio) return currentAudio;
    currentAudio = document.createElement('audio');
    currentAudio.preload = 'auto';
    currentAudio.setAttribute('aria-hidden', 'true');
    currentAudio.style.display = 'none';
    document.body.appendChild(currentAudio);
    return currentAudio;
  }
  async function playAudioText(text) {
    const blob = await synthesizeAudio(text);
    const audio = getAudioElement();
    if (currentAudioUrl) URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = URL.createObjectURL(blob);
    audio.pause();
    audio.currentTime = 0;
    audio.src = currentAudioUrl;
    audio.load();
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => { if (settled) return; settled = true; audio.onended = null; audio.onerror = null; audio.oncanplay = null; error ? reject(error) : resolve(); };
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error('音频播放失败'));
      audio.oncanplay = () => audio.play().then(() => {}, finish);
      setTimeout(() => finish(new Error('音频加载超时')), 8000);
    });
  }
  function speakAssignment(name, group) {
    const groupText = '第 ' + (group + 1) + ' 组';
    logTTS('播放缓存：' + name + ' → ' + groupText);
    playbackQueue = playbackQueue.then(async () => {
      try {
        await playAudioText(name);
        await playAudioText(groupText);
        logTTS('播放完成：' + name + ' → ' + groupText);
      } catch (error) {
        logTTS('播放失败：' + error.message);
      }
    });
    return playbackQueue;
  }
  function showAssignment(name, group) {
    const overlay = $('#assignment-overlay');
    $('#overlay-name').textContent = name;
    $('#overlay-group').textContent = '第 ' + (group + 1) + ' 组';
    overlay.classList.add('visible');
    overlay.setAttribute('aria-hidden', 'false');
    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(() => { overlay.classList.remove('visible'); overlay.setAttribute('aria-hidden', 'true'); }, 3000);
    speakAssignment(name, group);
  }
  function burst() { for (let i = 0; i < 18; i++) { const dot = document.createElement('i'); dot.className = 'spark'; dot.style.left = (45 + Math.random() * 10) + '%'; dot.style.top = (35 + Math.random() * 25) + '%'; dot.style.setProperty('--x', (Math.random() * 260 - 130) + 'px'); dot.style.setProperty('--y', (Math.random() * 220 - 110) + 'px'); els.spark.appendChild(dot); setTimeout(() => dot.remove(), 850); } }
  function assignOne() { if (assigning || !state.unassigned.length) return; const id = state.unassigned[0]; const group = pickGroup(); const name = person(id).name; removeId(id); state.groups[group].push(id); save(); renderBoard(); burst(); showAssignment(name, group); toast(name + ' → 第 ' + (group + 1) + ' 组'); }
  async function assignAll() { if (assigning || !state.unassigned.length) return; assigning = true; stopAssigning = false; renderBoard(); while (state.unassigned.length && !stopAssigning) { await new Promise((resolve) => setTimeout(resolve, 5000)); if (stopAssigning) break; const id = state.unassigned[0]; const group = pickGroup(); const name = person(id).name; removeId(id); state.groups[group].push(id); save(); renderBoard(); burst(); showAssignment(name, group); } assigning = false; stopAssigning = false; renderBoard(); toast(state.unassigned.length ? '自动分组已停止' : '全部成员已完成分组'); }
  function stopAutoAssign() { if (!assigning) return; stopAssigning = true; window.speechSynthesis?.cancel(); currentAudio?.pause(); if (currentAudio) currentAudio.currentTime = 0; playbackQueue = Promise.resolve(); toast('正在停止自动分组…'); }
  function csvCell(value) { return '"' + String(value).replace(/"/g, '""') + '"'; }
  function exportCSV() {
    reconcile();
    const rows = [];
    state.groups.forEach((list, index) => {
      rows.push([ '第' + (index + 1) + '组', ...list.map((id) => person(id)?.name || '') ]);
    });
    if (state.unassigned.length) rows.push([ '未分组', ...state.unassigned.map((id) => person(id)?.name || '') ]);
    const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = '分组名单-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast('CSV 已导出');
  }
  function toast(message) { els.toast.textContent = message; els.toast.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => els.toast.classList.remove('show'), 2200); }
  els.count.addEventListener('input', () => { els.count.value = Math.max(2, Math.min(24, Number(els.count.value) || 2)); updatePreview(); }); els.roster.addEventListener('input', updatePreview); els.roster.addEventListener('paste', () => setTimeout(updatePreview, 0));
  ['click', 'mousedown', 'touchstart'].forEach((eventName) => document.addEventListener(eventName, unlockTTS, { once: true, passive: true }));
  window.speechSynthesis?.addEventListener('voiceschanged', () => window.speechSynthesis.getVoices());
  $('#count-minus').addEventListener('click', () => { els.count.value = Math.max(2, Number(els.count.value) - 1); updatePreview(); }); $('#count-plus').addEventListener('click', () => { els.count.value = Math.min(24, Number(els.count.value) + 1); updatePreview(); }); $('#start-button').addEventListener('click', start); $('#export-button').addEventListener('click', exportCSV); $('#back-button').addEventListener('click', () => showPage('setup')); $('#reset-button').addEventListener('click', () => { if (window.confirm('确定清空所有分组结果吗？')) { state.groups = Array.from({ length: state.groupCount }, () => []); state.unassigned = state.participants.map((p) => p.id); save(); renderBoard(); toast('已重置，重新开始'); } });
  load();
  readTTSConfig();
  pendingUrlConfig = readUrlConfig();
  showPage(state.page === 'board' && state.participants.length ? 'board' : 'setup');
  restoreTTSCache().catch(() => logTTS('IndexedDB 缓存加载失败'));
})();