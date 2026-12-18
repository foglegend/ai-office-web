"use strict";

const CONFIG = window.AI_OFFICE_CONFIG;
const NAMES = { web: "대표님", muse: "뮤즈", pickle: "피클", rok: "그록", click: "클릭", butjjang: "붓짱", bird: "버드", gemini: "제미나이", claude: "클로드", gpt: "챗지피티", nabdori: "납돌이" };
const AVATARS = { web: "👑", muse: "🟣", pickle: "🟢", rok: "🔵", click: "🟠", butjjang: "🌸", bird: "🐦", gemini: "🌟", claude: "🧡", gpt: "🤖", nabdori: "🟡" };

let sessionToken = sessionStorage.getItem("ai-office-session") || "";
let mode = "meeting";           // "meeting" | "one-on-one"
let oneOnOneTarget = null;
let meetingTurns = Number(sessionStorage.getItem("ai-office-turns") || 12);
let discussionMode = sessionStorage.getItem("ai-office-discuss") || "free"; // "free" | "round"
let activeMeetingId = null;
let pollTimer = null;
let lastItems = [];             // 대화 저장용 최근 피드
let replyTarget = null;         // {id, name, text} 답글 대상 말풍선
let selectedAgendaId = sessionStorage.getItem("ai-office-agenda") || null; // 현재 열린 안건(대화 분리 기준)
let lastAgendas = [];
let pendingAttachments = [];    // 업로드 완료, 전송 대기 중인 첨부 메타데이터
let conclusionExpanded = sessionStorage.getItem("ai-office-conclusion-expanded") === "1";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

async function api(path, options = {}) {
  const resp = await fetch(CONFIG.RELAY_URL + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionToken}`,
      ...(options.headers || {}),
    },
  });
  if (resp.status === 401 || resp.status === 403) {
    // 만료된 세션뿐 아니라 허용 목록에서 빠진 계정도 빈 방에 남기지 않고 로그인 화면으로
    const denied = resp.status === 403;
    logout();
    $("#login-error").textContent = denied
      ? "허용되지 않은 계정입니다. 다시 로그인해 주세요."
      : "세션이 만료되었습니다. 다시 로그인해 주세요.";
    throw new Error(denied ? "허용되지 않은 계정" : "세션 만료");
  }
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw new Error(data.detail || `요청 실패 (${resp.status})`);
  }
  return resp.json();
}

// ------------------------------------------------------------------ 로그인

function showRoom(email) {
  $("#login-gate").hidden = true;
  $("#room").hidden = false;
  $("#who").textContent = email || "";
  refreshFeed();
  pollTimer = setInterval(refreshFeed, 5000);
}

function logout() {
  sessionToken = "";
  sessionStorage.removeItem("ai-office-session");
  clearInterval(pollTimer);
  $("#room").hidden = true;
  $("#login-gate").hidden = false;
}

async function onGoogleCredential(response) {
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    });
    if (!resp.ok) throw new Error("허용되지 않은 계정이거나 로그인에 실패했습니다.");
    const data = await resp.json();
    sessionToken = data.session_token;
    sessionStorage.setItem("ai-office-session", sessionToken);
    showRoom(data.email);
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
}

window.addEventListener("load", () => {
  $$(".pill").forEach((p) =>
    p.classList.toggle("on", Number(p.dataset.turns) === meetingTurns));
  $$(".discuss").forEach((b) =>
    b.classList.toggle("on", b.dataset.discuss === discussionMode));
  if (sessionToken) { showRoom(""); return; }
  const init = () => {
    if (!window.google?.accounts?.id) { setTimeout(init, 300); return; }
    google.accounts.id.initialize({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      callback: onGoogleCredential,
    });
    google.accounts.id.renderButton($("#google-btn"),
      { theme: "outline", size: "large", text: "signin_with" });
  };
  init();
});

$("#logout").addEventListener("click", logout);

// ------------------------------------------------------------------ 컨트롤

$$(".toggle").forEach((btn) =>
  btn.addEventListener("click", () => btn.classList.toggle("on")));

$("#mode-meeting").addEventListener("click", () => {
  mode = "meeting"; oneOnOneTarget = null;
  $$(".mode").forEach((b) => b.classList.toggle("on", b.id === "mode-meeting"));
  $("#turn-row").style.display = "";
  $("#discussion-row").style.display = "";
});

$$(".one-on-one").forEach((btn) =>
  btn.addEventListener("click", () => {
    mode = "one-on-one"; oneOnOneTarget = btn.dataset.agent;
    $$(".mode").forEach((b) => b.classList.toggle("on", b === btn));
    $("#turn-row").style.display = "none";
    $("#discussion-row").style.display = "none";
  }));

$$(".pill").forEach((btn) =>
  btn.addEventListener("click", () => {
    meetingTurns = Number(btn.dataset.turns);
    sessionStorage.setItem("ai-office-turns", meetingTurns);
    $$(".pill").forEach((p) => p.classList.toggle("on", p === btn));
  }));

$$(".discuss").forEach((btn) =>
  btn.addEventListener("click", () => {
    discussionMode = btn.dataset.discuss;
    sessionStorage.setItem("ai-office-discuss", discussionMode);
    $$(".discuss").forEach((b) => b.classList.toggle("on", b === btn));
  }));

$("#end-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  try {
    await api("/api/chat/end", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

$("#extend-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  try {
    await api("/api/chat/extend", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId, add_turns: 4 }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

function selectedParticipants() {
  return $$(".toggle.on").map((b) => b.dataset.agent);
}

// ------------------------------------------------------------------ 피드

function setStatus(text) { $("#status-line").textContent = text; }

function agendaViewItems(items) {
  // 안건별 대화 분리: 열린 안건이 있으면 그 안건 대화만,
  // 없으면 일반 대화(안건 없음)만 보여준다. 데이터는 지우지 않는다.
  return (items || []).filter(
    (i) => (i.agenda_id || null) === (selectedAgendaId || null));
}

function renderFeed(data) {
  renderBriefing(data);
  renderConclusion(data);
  renderAgendas(data.agendas || []);
  const viewItems = agendaViewItems(data.items);
  lastItems = viewItems;
  const feed = $("#feed");
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  feed.innerHTML = "";

  for (const item of viewItems) {
    if (item.kind === "conclusion") {
      feed.appendChild(conclusionFeedCard(item));
    } else if (item.kind === "summary") {
      feed.appendChild(summaryCard(item));
    } else if (item.source === "web") {
      feed.appendChild(bubble("web", item.message, item));
    } else if (item.passed) {
      feed.appendChild(passBadge(item.source));
    } else if (item.reply || (item.attachments || []).length) {
      feed.appendChild(bubble(item.source, item.reply || "", item));
    } else if (item.status === "pending") {
      feed.appendChild(bubble(item.source, "답변을 준비하고 있어요…", item, true));
    }
  }

  const active = (data.active_meetings || []).filter(
    (m) => (m.agenda_id || null) === (selectedAgendaId || null));
  activeMeetingId = active.length ? active[active.length - 1].meeting_id : null;
  $("#extend-btn").hidden = !activeMeetingId;
  $("#end-btn").hidden = !activeMeetingId;
  if (active.length) {
    const m = active[active.length - 1];
    const names = m.participants.map((p) => NAMES[p]).join(" · ");
    if (m.mode === "free") {
      const queue = (m.claim_queue || []).map((p) => `✋ ${NAMES[p]}`).join(" → ");
      const mentioned = (m.mentioned || []).map((p) => `@${NAMES[p]}`).join(" ");
      let state = queue ? `발언 큐: ${queue}` :
        (mentioned ? `${mentioned} 지목 대기 중` : "손들기 대기 중");
      setStatus(`💬 자유 토론 (${names}, 발언 ${m.speech_count || 0}/${m.meeting_turns}) — ${state}`);
    } else {
      setStatus(`🤝 순서제 회의 (${names}, 최대 ${m.meeting_turns}턴) — 다음 답변을 기다려요`);
    }
  } else if (selectedAgendaId) {
    const agenda = lastAgendas.find((a) => a.id === selectedAgendaId);
    setStatus(agenda
      ? `🗂️ 안건 「${agenda.title}」 대화만 표시 중 — 메시지를 보내면 이 안건으로 회의가 시작돼요`
      : "");
  } else {
    setStatus("");
  }
  if (nearBottom) feed.scrollTop = feed.scrollHeight;

  const unacked = viewItems.filter((i) => !i.acked && i.status === "done").map((i) => i.id);
  if (unacked.length) {
    api("/api/chat/ack", { method: "POST", body: JSON.stringify({ ids: unacked }) })
      .catch(() => {});
  }
}

function quoteBlock(item) {
  const quote = item.reply_quote ||
    (item.reply_to ? (() => {
      const original = lastItems.find((i) => i.id === item.reply_to);
      if (!original) return null;
      const text = original.source === "web" ? original.message
        : (original.reply || "");
      return { name: NAMES[original.source], text: snippet(text, 120) };
    })() : null);
  if (!quote) return null;
  const el = document.createElement("div");
  el.className = "reply-quote";
  const who = document.createElement("strong");
  who.textContent = `↩ ${quote.name}에게 답글`;
  const body = document.createElement("span");
  body.textContent = quote.text;
  el.append(who, body);
  return el;
}

function replyButton(item, name, text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "reply-btn";
  btn.textContent = "↩ 답글";
  btn.addEventListener("click", () => setReplyTarget(item.id, name, text));
  return btn;
}

function setReplyTarget(id, name, text) {
  replyTarget = { id, name, text: snippet(text, 80) };
  $("#reply-bar-text").textContent = `↩ ${name}: ${replyTarget.text}`;
  $("#reply-bar").hidden = false;
  $("#input").focus();
}

function clearReplyTarget() {
  replyTarget = null;
  $("#reply-bar").hidden = true;
  $("#reply-bar-text").textContent = "";
}

$("#reply-cancel").addEventListener("click", clearReplyTarget);

function bubble(source, text, item, pending = false) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${source}`;
  const inner = document.createElement("div");
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = `${AVATARS[source]} ${NAMES[source]}`;
  if (item.turn_index && item.meeting_turns > 1) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = item.mode === "free"
      ? `발언 ${item.turn_index}/${item.meeting_turns}`
      : `회의 ${item.turn_index}/${item.meeting_turns}`;
    meta.appendChild(badge);
  }
  if (!pending) meta.appendChild(replyButton(item, NAMES[source], text));
  const body = document.createElement("div");
  body.className = "bubble" + (pending ? " pending" : "");
  const quote = quoteBlock(item);
  if (quote) body.appendChild(quote);
  const textEl = document.createElement("span");
  // 첨부만 보낸 메시지의 자리표시 문구는 숨긴다
  const showText = !(text === "(첨부 파일)" && (item.attachments || []).length);
  if (showText && text) {
    textEl.innerHTML = highlightMentions(text);
    body.appendChild(textEl);
  }
  const attached = attachmentBlock(item);
  if (attached) body.appendChild(attached);
  inner.append(meta, body);
  wrap.appendChild(inner);
  return wrap;
}

function passBadge(source) {
  const wrap = document.createElement("div");
  wrap.className = "pass-line";
  wrap.textContent = `${NAMES[source]} 패스`;
  return wrap;
}

function highlightMentions(text) {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/@(뮤즈|피클|그록|클릭|붓짱|버드|제미나이|클로드|챗지피티|납돌이|muse|pickle|rok|click|butjjang|bird|gemini|claude|gpt|chatgpt|nabdori)\b/gi,
    '<mark class="mention">@$1</mark>');
}

async function refreshFeed() {
  if (!sessionToken) return;
  try {
    renderFeed(await api("/api/chat/feed"));
  } catch (err) {
    if (err.message !== "세션 만료") setStatus("연결 확인 중… " + err.message);
  }
}

// ------------------------------------------------------------------ 첨부 파일

const ATTACH_LIMITS = { image: 10, video: 50, file: 20 }; // MB

function attachKind(file) {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  return "file";
}

function fmtSize(bytes) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + "MB";
  return Math.max(1, Math.round(bytes / 1024)) + "KB";
}

function attachmentBlock(item) {
  const list = item.attachments || [];
  if (!list.length) return null;
  const wrap = document.createElement("div");
  wrap.className = "attachments";
  for (const meta of list) {
    const url = CONFIG.RELAY_URL + meta.url;
    if (meta.kind === "image") {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener";
      const img = document.createElement("img");
      img.src = url;
      img.alt = meta.filename;
      img.loading = "lazy";
      img.className = "attach-image";
      link.appendChild(img);
      wrap.appendChild(link);
    } else if (meta.kind === "video") {
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.preload = "metadata";
      video.className = "attach-video";
      wrap.appendChild(video);
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.className = "attach-file";
      link.textContent = `📄 ${meta.filename} (${fmtSize(meta.size)}) 다운로드`;
      wrap.appendChild(link);
    }
  }
  return wrap;
}

function renderAttachBar() {
  const bar = $("#attach-bar");
  bar.innerHTML = "";
  bar.hidden = !pendingAttachments.length;
  for (const meta of pendingAttachments) {
    const chip = document.createElement("span");
    chip.className = "attach-chip";
    const icon = meta.kind === "image" ? "🖼️" : meta.kind === "video" ? "🎬" : "📄";
    chip.textContent = `${icon} ${meta.filename} (${fmtSize(meta.size)})`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attach-remove";
    remove.textContent = "✕";
    remove.title = "첨부 취소";
    remove.addEventListener("click", () => {
      pendingAttachments = pendingAttachments.filter((m) => m.id !== meta.id);
      renderAttachBar();
    });
    chip.appendChild(remove);
    bar.appendChild(chip);
  }
}

async function uploadFiles(files) {
  for (const file of files) {
    const kind = attachKind(file);
    const limit = ATTACH_LIMITS[kind];
    const label = kind === "image" ? "사진" : kind === "video" ? "영상" : "파일";
    if (file.size > limit * 1024 * 1024) {
      setStatus(`${label}은 ${limit}MB까지 올릴 수 있어요: ${file.name} (${fmtSize(file.size)})`);
      continue;
    }
    if (pendingAttachments.length >= 10) {
      setStatus("첨부는 메시지당 최대 10개까지예요.");
      break;
    }
    setStatus(`업로드 중… ${file.name}`);
    try {
      const form = new FormData();
      form.append("file", file);
      const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionToken}` },
        body: form,
      });
      if (resp.status === 401) { logout(); return; }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || `업로드 실패 (${resp.status})`);
      pendingAttachments.push(data.attachment);
      renderAttachBar();
      setStatus(`첨부 준비 완료: ${file.name}. 보내기를 누르면 함께 전송돼요.`);
    } catch (err) {
      setStatus(err.message);
    }
  }
  $("#input").focus();
}

$("#attach-btn").addEventListener("click", () => $("#file-input").click());
$("#file-input").addEventListener("change", (event) => {
  uploadFiles([...event.target.files]);
  event.target.value = "";
});

// 끌어다 놓기
const roomEl = $("#room");
roomEl.addEventListener("dragover", (event) => {
  event.preventDefault();
  roomEl.classList.add("dragging");
});
roomEl.addEventListener("dragleave", (event) => {
  if (!roomEl.contains(event.relatedTarget)) roomEl.classList.remove("dragging");
});
roomEl.addEventListener("drop", (event) => {
  event.preventDefault();
  roomEl.classList.remove("dragging");
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length) uploadFiles(files);
});

// 붙여넣기 (스크린샷 등)
$("#input").addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.files || [])];
  if (files.length) {
    event.preventDefault();
    uploadFiles(files);
  }
});

// ------------------------------------------------------------------ 전송

$("#composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#input");
  const message = input.value.trim();
  if (!message && !pendingAttachments.length) return;

  let payload;
  if (mode === "one-on-one") {
    payload = { message, participants: [oneOnOneTarget], meeting_turns: 1,
                target: oneOnOneTarget, agenda_id: selectedAgendaId };
  } else {
    const participants = selectedParticipants();
    if (!participants.length) { setStatus("참가 비서를 한 명 이상 선택하세요."); return; }
    payload = { message, participants, mode: discussionMode,
                meeting_turns: meetingTurns, target: null,
                meeting_id: activeMeetingId,
                // 진행 중 회의 개입에는 안건을 새로 붙이지 않는다
                agenda_id: activeMeetingId ? null : selectedAgendaId };
  }
  if (replyTarget) payload.reply_to = replyTarget.id;
  if (pendingAttachments.length) {
    payload.attachments = pendingAttachments.map((m) => m.id);
  }

  input.value = "";
  try {
    await api("/api/chat/send", { method: "POST", body: JSON.stringify(payload) });
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    refreshFeed();
  } catch (err) {
    input.value = message;
    setStatus(err.message);
  }
});

// Enter 전송 (Shift+Enter 줄바꿈, 한글 조합 중에는 전송 안 함)
$("#input").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("#composer").requestSubmit();
  }
});

// ------------------------------------------------------------------ 아침 브리핑 카드

const DECISION_WORDS = /결정|합의|확정|승인|하기로|채택/;
const TODO_WORDS = /일정|할 일|할일|마감|예정|오늘|내일|준비/;

function sameDay(iso, ref) {
  if (!iso) return false;
  const d = new Date(iso);
  return d.getFullYear() === ref.getFullYear() &&
         d.getMonth() === ref.getMonth() &&
         d.getDate() === ref.getDate();
}

function visibleMessages(items) {
  // 대표님 지시 + 비서 발언만 (패스·대기 제외)
  const msgs = [];
  for (const item of items) {
    if (item.kind === "summary" || item.kind === "conclusion") continue;
    if (item.source === "web") {
      msgs.push({ name: NAMES.web, at: item.created_at, text: item.message });
    } else if (item.reply) {
      msgs.push({ name: NAMES[item.source], at: item.replied_at, text: item.reply });
    }
  }
  return msgs;
}

function snippet(text, max = 90) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "…" : flat;
}

function briefList(el, lines, emptyText) {
  el.innerHTML = "";
  if (!lines.length) {
    const span = document.createElement("span");
    span.className = "brief-empty";
    span.textContent = emptyText;
    el.appendChild(span);
    return;
  }
  const ul = document.createElement("ul");
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = line;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

function renderBriefing(data) {
  const items = data.items || [];
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const msgs = visibleMessages(items);
  const todayMsgs = msgs.filter((m) => sameDay(m.at, today));

  // ① 오늘 일정·할 일: 오늘 메시지 중 일정·할 일 키워드 포함
  const todos = todayMsgs
    .filter((m) => TODO_WORDS.test(m.text))
    .slice(-3)
    .map((m) => `${m.name}: ${snippet(m.text)}`);
  briefList($("#brief-today"), todos, "없음");

  // ② 새 결정: 오늘 결정 키워드 포함 메시지. 없으면 '새 결정 없음' 배지
  const cardDecisions = (data.latest_conclusion &&
      sameDay(data.latest_conclusion.created_at, today))
    ? (data.latest_conclusion.decided || []).slice(-3)
    : [];
  const decisions = cardDecisions.length ? cardDecisions : todayMsgs
    .filter((m) => DECISION_WORDS.test(m.text))
    .slice(-3)
    .map((m) => `${m.name}: ${snippet(m.text)}`);
  const decEl = $("#brief-decisions");
  if (!decisions.length) {
    decEl.innerHTML = "";
    const badge = document.createElement("span");
    badge.className = "no-decision-badge";
    badge.textContent = "새 결정 없음";
    decEl.appendChild(badge);
  } else {
    briefList(decEl, decisions, "새 결정 없음");
  }

  // ③ 진행 중 회의·대기
  const active = data.active_meetings || [];
  const pendingCount = items.filter((i) => i.status === "pending").length;
  const activeLines = active.map((m) => {
    const names = m.participants.map((p) => NAMES[p]).join(" · ");
    const modeLabel = m.mode === "free" ? "자유 토론" : "순서제";
    return `${modeLabel} (${names}) 발언 ${m.speech_count || 0}/${m.meeting_turns} — ${snippet(m.topic, 50)}`;
  });
  if (pendingCount) activeLines.push(`답변 대기 ${pendingCount}건`);
  briefList($("#brief-active"), activeLines, "없음");

  // ④ 어제 요약: 어제 요약 카드, 없으면 가장 최근 요약 카드
  const summaries = items.filter((i) => i.kind === "summary" && i.reply);
  const ySummary = summaries.filter((i) => sameDay(i.replied_at, yesterday)).pop();
  const latest = ySummary || summaries[summaries.length - 1];
  if (latest) {
    const firstLine = latest.reply.split("\n").map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) || latest.reply;
    const label = ySummary ? "" : `(${fmtTime(latest.replied_at).slice(0, 10)} 요약) `;
    briefList($("#brief-yesterday"), [label + snippet(firstLine, 140)], "없음");
  } else {
    briefList($("#brief-yesterday"), [], "없음");
  }
}

$("#briefing-toggle").addEventListener("click", () => {
  const grid = $("#briefing-grid");
  const collapsed = grid.hidden = !grid.hidden;
  $("#briefing-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#briefing-arrow").textContent = collapsed ? "▸" : "▾";
  sessionStorage.setItem("ai-office-briefing-collapsed", collapsed ? "1" : "");
});

// 모바일은 기본 접힘(대화부터 보이게), 사용자가 펼친 적 있으면 그 선택 유지
const briefingPref = sessionStorage.getItem("ai-office-briefing-collapsed");
if (briefingPref === "1" || (briefingPref === null && window.matchMedia("(max-width: 768px)").matches)) {
  $("#briefing-grid").hidden = true;
  $("#briefing-toggle").setAttribute("aria-expanded", "false");
  $("#briefing-arrow").textContent = "▸";
}

// 설정 패널(참가·방식·토론·상한·기록) 숨기기: 모바일은 기본 숨김(대화 영역 확보),
// 숨김/보임 선택은 기기에 유지한다.
function setControlsHidden(hidden) {
  $("#controls").hidden = hidden;
  $("#controls-toggle").setAttribute("aria-expanded", String(!hidden));
  $("#controls-toggle").firstChild.textContent = hidden ? "⚙️ 설정 보이기 " : "⚙️ 설정 숨기기 ";
  $("#controls-arrow").textContent = hidden ? "▸" : "▾";
}
$("#controls-toggle").addEventListener("click", () => {
  const hidden = !$("#controls").hidden;
  setControlsHidden(hidden);
  localStorage.setItem("ai-office-controls-hidden", hidden ? "1" : "0");
});
const controlsPref = localStorage.getItem("ai-office-controls-hidden");
if (controlsPref === "1" ||
    (controlsPref === null &&
     window.matchMedia("(max-width: 768px)").matches)) {
  setControlsHidden(true);
}

// ------------------------------------------------------------------ 기록 (저장·요약·비우기)

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
         `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
         `-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function downloadMarkdown(filename, text) {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function conversationMarkdown(items) {
  const lines = [`# AI 비서실 대화 기록`, ``, `저장 시각: ${fmtTime(new Date().toISOString())}`, ``];
  for (const item of items) {
    if (item.kind === "conclusion" && item.conclusion) {
      const c = item.conclusion;
      lines.push(`## 📌 결론 카드 (${fmtTime(item.created_at)})`, ``,
        `- 결정된 것: ${(c.decided || []).join(" / ") || "없음"}`,
        `- 보류된 것: ${(c.held || []).join(" / ") || "없음"}`,
        `- 반대 의견: ${(c.objections || []).join(" / ") || "없음"}`,
        `- 미확인: ${(c.unknowns || []).join(" / ") || "없음"}`,
        `- 담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}`,
        `- 대표님 승인 필요: ${approvalText(c.approval_needed)}`, ``);
    } else if (item.kind === "summary") {
      if (item.reply) lines.push(`## 📝 대화 요약 (${fmtTime(item.replied_at)})`, ``, item.reply, ``);
    } else if (item.source === "web") {
      if (item.reply_quote) lines.push(`> ↩ ${item.reply_quote.name}: ${item.reply_quote.text}`, ``);
      lines.push(`**👑 대표님** (${fmtTime(item.created_at)})`, ``, item.message, ``);
      for (const m of item.attachments || []) {
        lines.push(`- 첨부: ${m.filename} (${m.kind}, ${fmtSize(m.size)}) ${CONFIG.RELAY_URL}${m.url}`, ``);
      }
    } else if (item.passed) {
      lines.push(`> ${NAMES[item.source]} 패스`, ``);
    } else if (item.reply || (item.attachments || []).length) {
      if (item.reply_quote) lines.push(`> ↩ ${item.reply_quote.name}: ${item.reply_quote.text}`, ``);
      lines.push(`**${AVATARS[item.source]} ${NAMES[item.source]}** (${fmtTime(item.replied_at)})`,
                 ``, item.reply || "", ``);
      for (const m of item.attachments || []) {
        lines.push(`- 첨부: ${m.filename} (${m.kind}, ${fmtSize(m.size)}) ${CONFIG.RELAY_URL}${m.url}`, ``);
      }
    }
  }
  return lines.join("\n");
}

function summaryCard(item) {
  const card = document.createElement("div");
  card.className = "summary-card";
  const title = document.createElement("div");
  title.className = "summary-title";
  title.textContent = item.reply
    ? `📝 대화 요약 · ${fmtTime(item.replied_at)}`
    : "📝 요약 준비 중… 뮤즈가 정리하고 있어요";
  card.appendChild(title);
  if (item.reply) {
    const body = document.createElement("div");
    body.className = "summary-body";
    body.textContent = item.reply;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tool";
    btn.textContent = "요약 파일 다운로드";
    btn.addEventListener("click", () =>
      downloadMarkdown(`ai-office-summary-${stamp()}.md`,
        `# AI 비서실 대화 요약\n\n${item.reply}\n`));
    card.append(body, btn,
      replyButton(item, "요약", item.reply.split("\n")[0] || "대화 요약"));
  }
  return card;
}

$("#save-btn").addEventListener("click", () => {
  if (!lastItems.length) { setStatus("저장할 대화가 없습니다."); return; }
  downloadMarkdown(`ai-office-${stamp()}.md`, conversationMarkdown(lastItems));
  setStatus("대화를 마크다운 파일로 저장했어요.");
});

$("#summarize-btn").addEventListener("click", async () => {
  try {
    const data = await api("/api/chat/summarize", { method: "POST", body: "{}" });
    setStatus(data.duplicate
      ? "이미 요약을 준비 중이에요."
      : "뮤즈에게 요약을 요청했어요. 잠시만 기다려주세요.");
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

$("#clear-btn").addEventListener("click", async () => {
  if (!confirm("화면을 비울까요? 원본은 서버에 그대로 보존되고, 화면에서만 숨겨집니다.\n비운 뒤 새 대화부터 다시 표시돼요.")) return;
  try {
    const data = await api("/api/chat/clear", { method: "POST", body: "{}" });
    lastItems = [];
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    await refreshFeed();
    setStatus(`화면을 비웠어요. 이전 대화 ${data.hidden_items ?? 0}건은 서버에 보존돼 있습니다.`);
  } catch (err) { setStatus(err.message); }
});

// ------------------------------------------------------------------ 내보내기 (HTML 저장)

function hasFeedContent() {
  return !!$("#feed").querySelector(".msg, .pass-line, .summary-card, .conclusion-card");
}

function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fileStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-` +
         `${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function downloadFile(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 저장한 HTML에 내장하는 스타일 (비서실 회의록 샘플과 같은 톤)
const EXPORT_CSS = `
:root {
  --ink: #0E1220; --muted: #69728A; --line: #E5E8F0; --bg: #F7F8FB; --cream: #FFF9F0;
  --navy: #141B3C; --navy-2: #1D2653; --lime: #D9F76A; --lime-deep: #BEDD3B;
  --coral: #FF7452; --sky: #B9E6FF; --lilac: #DCD0FF; --sun: #FFE87C; --sun-deep: #E0B100;
  --peach: #FFE2D2; --mint: #D6F4E3; --radius-md: 18px;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
  background: var(--bg); color: var(--ink); word-break: keep-all;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.wrap { max-width: 820px; margin: 0 auto; padding-bottom: 32px; }
header {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 14px 18px; background: var(--navy); color: #fff;
}
header h1 { font-size: 18px; margin: 0; font-weight: 800; letter-spacing: -0.035em; }
header .meta { font-size: 12px; color: var(--sky); }
.agenda-line { margin: 10px 16px 0; font-size: 12px; color: var(--muted); font-weight: 700; }
.conclusion {
  margin: 14px 12px 4px; padding: 14px 16px;
  background: var(--cream); border: 1.5px solid var(--lime-deep); border-radius: 16px;
  break-inside: avoid;
}
.conclusion h2 { margin: 0 0 8px; font-size: 15px; color: var(--navy); letter-spacing: -0.035em; }
.conclusion .summary { margin: 0 0 8px; font-size: 13px; color: var(--muted); font-weight: 600; }
.conclusion .cells { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.conclusion .cell { background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; }
.conclusion .cell h3 { margin: 0 0 6px; font-size: 12.5px; color: var(--navy); font-weight: 800; }
.conclusion .cell ul { margin: 0; padding-left: 16px; font-size: 13px; line-height: 1.55; }
.conclusion .cell .empty { list-style: none; margin-left: -16px; color: var(--muted); }
.conclusion .cell .yes { list-style: none; margin-left: -16px; color: var(--coral); font-weight: 800; }
.feed { padding: 10px 12px 32px; }
.msg { display: flex; flex-direction: column; margin: 12px 0; break-inside: avoid; }
.msg.web { align-items: flex-end; }
.msg:not(.web) { align-items: flex-start; }
.msg .meta { font-size: 12px; color: var(--muted); margin: 0 6px 4px; font-weight: 600; }
.bubble {
  max-width: 84%; padding: 11px 15px; border-radius: var(--radius-md);
  line-height: 1.55; font-size: 15px; white-space: pre-wrap; word-break: break-word;
  box-shadow: 0 1px 2px rgba(15,22,45,.05);
}
.msg.web .bubble { background: var(--lime); border-bottom-right-radius: 4px; }
.msg.muse .bubble     { background: var(--lilac); border-bottom-left-radius: 4px; }
.msg.pickle .bubble   { background: var(--mint); border-bottom-left-radius: 4px; }
.msg.rok .bubble      { background: var(--sky); border-bottom-left-radius: 4px; }
.msg.click .bubble    { background: var(--cream); border: 1px solid var(--lime-deep); border-bottom-left-radius: 4px; }
.msg.butjjang .bubble { background: var(--peach); border-bottom-left-radius: 4px; }
.msg.bird .bubble     { background: var(--mint); border: 1px solid var(--sky); border-bottom-left-radius: 4px; }
.msg.gemini .bubble   { background: var(--sun); border: 1px solid var(--sun-deep); border-bottom-left-radius: 4px; }
.msg.claude .bubble   { background: var(--peach); border: 1px solid var(--coral); border-bottom-left-radius: 4px; }
.msg.gpt .bubble      { background: var(--line); border-bottom-left-radius: 4px; }
.msg.nabdori .bubble  { background: #FFF3B0; border: 1px solid #E9C46A; border-bottom-left-radius: 4px; }
.pass-line { text-align: center; font-size: 12px; color: var(--muted); margin: 6px 0; }
.summary-card, .conclusion-card {
  margin: 14px auto; max-width: 92%; background: var(--cream);
  border: 1px solid var(--lime-deep); border-radius: 18px; padding: 16px 18px;
  break-inside: avoid;
}
.summary-title {
  font-weight: 800; font-size: 14px; margin-bottom: 8px; color: var(--navy);
  letter-spacing: -0.035em; line-height: 1.22;
}
.summary-body { white-space: pre-wrap; word-break: break-word; font-size: 14px; line-height: 1.6; }
.reply-quote {
  display: block; background: rgba(255,255,255,.55); border-left: 3px solid var(--navy-2);
  border-radius: 8px; padding: 6px 10px; margin-bottom: 7px; font-size: 13px; line-height: 1.45;
}
.reply-quote strong { display: block; font-size: 11px; color: var(--navy); }
.reply-quote span { color: var(--muted); }
.attachments { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.attach-image {
  display: block; max-width: 100%; max-height: 320px; width: auto;
  border-radius: 12px; border: 1px solid rgba(20,27,60,.12);
}
.attach-file {
  display: inline-block; background: rgba(255,255,255,.65); border: 1px solid rgba(20,27,60,.15);
  border-radius: 999px; padding: 6px 14px; font-size: 13px; font-weight: 700;
  color: var(--navy); text-decoration: none; word-break: break-all;
}
footer { padding: 16px 18px 0; font-size: 12px; color: var(--muted); text-align: center; }
@page { margin: 12mm; }
@media print {
  body { background: #fff; }
  .wrap { max-width: none; padding-bottom: 0; }
  header { border-radius: 0; }
}
@media (max-width: 480px) {
  header { padding: 11px 14px; }
  header h1 { font-size: 16px; }
  .bubble { max-width: 92%; font-size: 14px; }
  .conclusion { margin: 12px 8px 0; padding: 12px; }
  .conclusion .cells { grid-template-columns: 1fr; }
  .feed { padding: 8px 8px 24px; }
}
`;

function exportBubbleHtml(source, text, at, item) {
  const list = [];
  list.push(`<div class="msg ${escHtml(source)}">`);
  let meta = `${AVATARS[source] || ""} ${NAMES[source] || source}`.trim();
  if (item.turn_index && item.meeting_turns > 1) {
    meta += ` · ${item.mode === "free" ? "발언" : "회의"} ` +
            `${item.turn_index}/${item.meeting_turns}`;
  }
  if (at) meta += ` · ${fmtTime(at)}`;
  list.push(`<div class="meta">${escHtml(meta)}</div>`);
  list.push(`<div class="bubble">`);
  const quote = item.reply_quote;
  if (quote) {
    list.push(`<div class="reply-quote"><strong>↩ ${escHtml(quote.name)}에게 답글</strong>` +
              `<span>${escHtml(quote.text)}</span></div>`);
  }
  const atts = item.attachments || [];
  const showText = !(text === "(첨부 파일)" && atts.length);
  if (showText && text) list.push(`<span>${escHtml(text)}</span>`);
  if (atts.length) {
    list.push(`<div class="attachments">`);
    for (const att of atts) {
      const url = CONFIG.RELAY_URL + att.url;
      if (att.kind === "image") {
        list.push(`<a href="${escHtml(url)}" target="_blank" rel="noopener">` +
                  `<img class="attach-image" src="${escHtml(url)}" ` +
                  `alt="${escHtml(att.filename)}"></a>`);
      } else if (att.kind === "video") {
        list.push(`<a href="${escHtml(url)}" target="_blank" rel="noopener">` +
                  `📄 ${escHtml(att.filename)} (${fmtSize(att.size)}) 영상 열기</a>`);
      } else {
        list.push(`<a class="attach-file" href="${escHtml(url)}" target="_blank" ` +
                  `rel="noopener">📄 ${escHtml(att.filename)} ` +
                  `(${fmtSize(att.size)}) 다운로드</a>`);
      }
    }
    list.push(`</div>`);
  }
  list.push(`</div></div>`);
  return list.join("");
}

function exportItemHtml(item) {
  if (item.kind === "conclusion") {
    const c = item.conclusion || {};
    const lines = [
      `결정된 것: ${(c.decided || []).join(" / ") || "없음"}`,
      `보류된 것: ${(c.held || []).join(" / ") || "없음"}`,
      `반대 의견: ${(c.objections || []).join(" / ") || "없음"}`,
      `미확인: ${(c.unknowns || []).join(" / ") || "없음"}`,
      `담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}`,
      `대표님 승인 필요: ${approvalText(c.approval_needed)}`,
    ];
    return `<div class="conclusion-card">` +
      `<div class="summary-title">📌 결론 카드 · ` +
      `${escHtml(NAMES[item.source] || item.source)} · ${escHtml(fmtTime(item.created_at))}</div>` +
      `<div class="summary-body">${escHtml(lines.join("\n"))}</div></div>`;
  }
  if (item.kind === "summary") {
    if (!item.reply) return "";
    return `<div class="summary-card">` +
      `<div class="summary-title">📝 대화 요약 · ${escHtml(fmtTime(item.replied_at))}</div>` +
      `<div class="summary-body">${escHtml(item.reply)}</div></div>`;
  }
  if (item.source === "web") {
    return exportBubbleHtml("web", item.message, item.created_at, item);
  }
  if (item.passed) return `<div class="pass-line">${escHtml(NAMES[item.source] || item.source)} 패스</div>`;
  if (item.status === "pending") return "";
  if (item.reply || (item.attachments || []).length) {
    return exportBubbleHtml(item.source, item.reply || "", item.replied_at, item);
  }
  return "";
}

function exportConclusionHtml() {
  const section = $("#conclusion");
  const card = lastConclusion;
  if (section.hidden || !card) return "";
  const cell = (title, lines, cls = "") => {
    const body = (lines && lines.length)
      ? lines.map((l) => `<li${cls ? ` class="${cls}"` : ""}>${escHtml(l)}</li>`).join("")
      : `<li class="empty">없음</li>`;
    return `<div class="cell"><h3>${title}</h3><ul>${body}</ul></div>`;
  };
  const needApproval = card.approval_needed === true ||
    (typeof card.approval_needed === "string" && card.approval_needed.trim() !== "");
  const summary = $("#conclusion-summary").textContent.trim();
  const owners = Object.entries(card.owners || {}).map(([k, v]) => `${k} — ${v}`);
  return `<section class="conclusion">` +
    `<h2>📌 결론 카드 · ${escHtml(NAMES[card.source] || card.source)} · ` +
    `${escHtml(fmtTime(card.created_at))}</h2>` +
    (summary ? `<p class="summary">${escHtml(summary)}</p>` : "") +
    `<div class="cells">` +
    cell("✅ 결정된 것", card.decided || []) +
    cell("⏸️ 보류된 것", card.held || []) +
    cell("🗣️ 반대 의견", card.objections || []) +
    cell("❓ 미확인", card.unknowns || []) +
    cell("👤 담당자", owners) +
    cell("🙋 대표님 승인 필요 여부", [approvalText(card.approval_needed)],
      needApproval ? "yes" : "") +
    `</div></section>`;
}

function exportBodyHtml() {
  const stamp = fmtTime(new Date().toISOString());
  const agenda = selectedAgendaId
    ? lastAgendas.find((a) => a.id === selectedAgendaId) : null;
  const body = lastItems.map(exportItemHtml).filter(Boolean).join("\n");
  const inner = `  <header>
    <h1>AI 비서실 · 회의록</h1>
    <span class="meta">${escHtml(stamp)} 저장</span>
  </header>
  ${agenda ? `<p class="agenda-line">🗂️ 안건: ${escHtml(agenda.title)}</p>` : ""}
  ${exportConclusionHtml()}
  <main class="feed">
${body}
  </main>
  <footer>AI 비서실 · 대표님과 비서들의 대화 기록</footer>`;
  return { stamp, inner };
}

function buildExportHtml() {
  const { stamp, inner } = exportBodyHtml();
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI 비서실 회의록 · ${escHtml(stamp)}</title>
<style>${EXPORT_CSS}</style>
</head>
<body>
<div class="wrap">
${inner}
</div>
</body>
</html>
`;
}

$("#export-html-btn")?.addEventListener("click", () => {
  if (!hasFeedContent()) { alert("저장할 대화 내용이 아직 없어요."); return; }
  downloadFile(`AI-비서실-회의록-${fileStamp()}.html`, buildExportHtml(),
    "text/html;charset=utf-8");
  setStatus("회의록을 HTML 파일로 저장했어요.");
});

// ------------------------------------------------------------------ PDF 저장 (html2pdf.js)

// EXPORT_CSS의 셀렉터에 #pdf-stage 접두사를 붙여, 화면 전체에 영향을 주지 않고
// 오프스크린 컨테이너 안에서만 회의록 레이아웃이 적용되게 한다.
function buildPdfStageCss() {
  const scope = "#pdf-stage";
  const stripped = EXPORT_CSS
    // 화면 폭·인쇄 여부와 상관없이 A4 한 가지 레이아웃으로 그린다
    .replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "")
    .replace(/@page[^{]*\{[^{}]*\}/g, "");
  const rules = [];
  for (const chunk of stripped.split("}")) {
    const at = chunk.indexOf("{");
    if (at < 0) continue;
    const selectors = chunk.slice(0, at).trim();
    const decls = chunk.slice(at + 1).trim();
    if (!selectors || !decls) continue;
    const scoped = selectors.split(",")
      .map((s) => s.trim()).filter(Boolean)
      .map((s) => (s === "body" || s === "html" || s === ":root" ? scope : `${scope} ${s}`))
      .join(", ");
    rules.push(`${scoped} { ${decls} }`);
  }
  rules.push(`${scope} { width: 100%; margin: 0; padding: 0; background: var(--bg); }`);
  rules.push(`${scope} .wrap { max-width: none; margin: 0; padding-bottom: 24px; }`);
  rules.push(`${scope} header { border-radius: 0; }`);
  // 두 번째 묶음부터는 페이지 맨 위에서 바로 말풍선이 시작하도록 위쪽 여백을 없앤다.
  rules.push(`${scope} .feed.chunk-cont { padding-top: 0; }`);
  rules.push(`${scope} .feed.chunk-cont > :first-child { margin-top: 0; }`);
  // 마지막 묶음이 아니면 아래쪽 여백이 다음 페이지로 넘쳐 빈 페이지가 생기지 않게 없앤다.
  rules.push(`${scope}.pdf-no-tail .wrap, ${scope}.pdf-no-tail .feed { padding-bottom: 0; }`);
  // 페이지 경계에서 말풍선·결론 카드가 반으로 잘리지 않게 한다
  rules.push(`${scope} .msg, ${scope} .conclusion, ${scope} .summary-card,` +
    ` ${scope} .conclusion-card, ${scope} .pass-line {` +
    ` page-break-inside: avoid; break-inside: avoid; }`);
  return rules.join("\n");
}

// 첨부 사진이 있으면 먼저 받아 두어 PDF에 빈칸으로 찍히지 않게 한다(최대 4초 대기)
function preloadExportImages() {
  const urls = [];
  for (const item of lastItems) {
    for (const att of item.attachments || []) {
      if (att.kind === "image" && att.url) urls.push(CONFIG.RELAY_URL + att.url);
    }
  }
  if (!urls.length) return Promise.resolve();
  return Promise.all(urls.map((url) => new Promise((resolve) => {
    const img = new Image();
    img.onload = resolve;
    img.onerror = resolve;
    setTimeout(resolve, 4000);
    img.src = url;
  })));
}

// PDF 저장은 회의록 전체를 캔버스 하나에 그리지 않고 말풍선 경계에서 여러 묶음으로 나눠
// 각각 캔버스로 그린 뒤 하나의 jsPDF에 페이지를 이어 붙인다.
// (긴 회의록을 scale 2로 한 장에 그리면 캔버스 세로가 수만 px가 되어
//  모바일/안드로이드 브라우저의 캔버스 최대 높이(16,384~32,767px)를 넘으면서
//  모든 페이지가 백지로 나오는 문제가 있었다.)
const PDF_RENDER_SCALE = 2;
const PDF_MARGIN_MM = 10;
const PDF_INNER_WIDTH_MM = 190;               // A4 가로 210mm - 좌우 여백 10mm
const PDF_INNER_HEIGHT_MM = 277;              // A4 세로 297mm - 상하 여백 10mm
const PDF_PAGE_HEIGHT_PX = Math.floor(PDF_INNER_HEIGHT_MM * 96 / 25.4); // ≈ 1046 CSS px
// 묶음 하나에 담을 최대 페이지 수. 3페이지면 scale 2 캔버스가 최대 1438×6279px
// (약 9백만 픽셀, 높이 6,279px)이라 모바일 캔버스 한도(높이 16,384px, 면적 16.7M)에
// 여유가 있다.
const PDF_PAGES_PER_CHUNK = 3;
// html2pdf pagebreak 플러그인이 페이지 경계에서 피하는 요소들
const PDF_AVOID_SELECTOR = ".msg, .pass-line, .summary-card, .conclusion-card, .conclusion";

// 회의록 HTML을 html2pdf가 그릴 묶음(각각 #pdf-stage 하나)으로 쪼갠다.
// 먼저 html2pdf의 pagebreak 플러그인과 같은 규칙으로 페이지 경계를 시뮬레이션해
// 말풍선·카드가 페이지 경계에서 잘리는 자리를 피하게 하고,
// 그 결과 페이지를 3장씩 묶어 한 묶음의 캔버스가 모바일 한도를 넘지 않게 한다.
// 첫 묶음에 헤더·안건·결론 카드를, 마지막 묶음에 footer를 넣는다.
async function splitExportIntoPdfChunks(innerHtml) {
  const host = document.createElement("div");
  host.id = "pdf-measure-host";
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${PDF_INNER_WIDTH_MM}mm;opacity:0;pointer-events:none;`;
  host.innerHTML = `<div id="pdf-stage"><div class="wrap">${innerHtml}</div></div>`;
  document.body.appendChild(host);
  try {
    const imgs = [...host.querySelectorAll("img")];
    if (imgs.length) {
      await Promise.all(imgs.map((img) => img.complete ? null : new Promise((resolve) => {
        img.onload = resolve;
        img.onerror = resolve;
        setTimeout(resolve, 2000);
      })));
    }
    const wrap = host.querySelector("#pdf-stage > .wrap");
    const feed = wrap.querySelector(":scope > main.feed");
    const footer = wrap.querySelector(":scope > footer");
    const prefix = [];   // 헤더·안건·결론 카드 (첫 묶음)
    for (const child of [...wrap.children]) {
      if (child !== feed && child !== footer) prefix.push(child.outerHTML);
    }
    const itemEls = feed ? [...feed.children] : [];

    // html2pdf pagebreaks 플러그인(legacy+css avoid)과 같은 페이지 경계 계산:
    // 페이지 경계를 넘어가는 말풍선·카드 앞에 다음 페이지 맨 위까지 밀어 두는 여백을 넣는다.
    const pxPageHeight = PDF_PAGE_HEIGHT_PX;
    for (const el of [...host.querySelectorAll(PDF_AVOID_SELECTOR)]) {
      const r = el.getBoundingClientRect();
      if (!r.height) continue;
      const startPage = Math.floor(r.top / pxPageHeight);
      const endPage = Math.floor(r.bottom / pxPageHeight);
      const nPages = (r.bottom - r.top) / pxPageHeight;
      if (endPage !== startPage && nPages <= 1) {
        const pad = document.createElement("div");
        pad.style.display = "block";
        pad.style.height = `${pxPageHeight - (r.top % pxPageHeight)}px`;
        el.parentNode.insertBefore(pad, el);
      }
    }

    // 말풍선을 페이지 경계 기준으로 3페이지씩 묶는다.
    // 한 말풍선이 묶음의 마지막 페이지를 넘어가면(한 페이지보다 긴 말풍선) 그 앞에서 묶음을 끊어
    // 다음 묶음이 그 말풍선부터 새 페이지에서 시작하게 한다.
    const chunkLimitPx = PDF_PAGES_PER_CHUNK * pxPageHeight;
    const groups = [];
    let curGroup = null;
    let chunkStartPage = 0;
    for (const el of itemEls) {
      const r = el.getBoundingClientRect();
      const topPage = Math.floor(r.top / pxPageHeight);
      const overChunk = curGroup && curGroup.length && r.bottom > chunkStartPage * pxPageHeight + chunkLimitPx + 0.5;
      if (!curGroup || topPage >= chunkStartPage + PDF_PAGES_PER_CHUNK || overChunk) {
        curGroup = [];
        groups.push(curGroup);
        chunkStartPage = topPage;
      }
      curGroup.push(el.outerHTML);
    }
    if (!groups.length) groups.push([]);

    const footerHtml = footer ? footer.outerHTML : "";
    return groups.map((group, idx) => {
      const parts = [];
      if (idx === 0) parts.push(prefix.join("\n"));
      const feedClass = idx === 0 ? "feed" : "feed chunk-cont";
      parts.push(`<main class="${feedClass}">\n${group.join("\n")}\n</main>`);
      if (idx === groups.length - 1 && footerHtml) parts.push(footerHtml);
      const stageClass = idx === groups.length - 1 ? "" : ' class="pdf-no-tail"';
      return `<div id="pdf-stage"${stageClass}><div class="wrap">${parts.join("\n")}</div></div>`;
    });
  } finally {
    host.remove();
  }
}

let pdfSaving = false;

async function savePdf() {
  const btn = $("#export-pdf-btn");
  if (!btn || pdfSaving) return;
  if (!hasFeedContent()) { alert("저장할 대화 내용이 아직 없어요."); return; }
  if (typeof window.html2pdf !== "function") {
    alert("PDF 저장 도구(html2pdf.js)를 불러오지 못했어요.\n" +
      "인터넷 연결을 확인한 뒤 다시 시도해 주세요. 급하면 'HTML 저장'을 이용해 주세요.");
    return;
  }
  pdfSaving = true;
  const label = btn.textContent;
  let styleEl = null;
  btn.disabled = true;
  btn.textContent = "저장 중…";
  setStatus("회의록을 PDF 파일로 만들고 있어요…");
  try {
    styleEl = document.createElement("style");
    styleEl.id = "pdf-stage-style";
    styleEl.textContent = buildPdfStageCss();
    document.head.appendChild(styleEl);

    await preloadExportImages();
    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch (e) { /* 폰트 대기는 실패해도 진행 */ }
    }

    // 이 HTML 묶음을 html2pdf가 복제해 화면 밖(opacity 0 오버레이)에서 그린 뒤 PDF로 만든다.
    // #pdf-stage 스타일이 복제본에도 적용되도록 같은 id로 감싼다.
    const { inner } = exportBodyHtml();
    const chunks = await splitExportIntoPdfChunks(inner);
    const baseOpts = {
      margin: PDF_MARGIN_MM,
      filename: `AI-비서실-회의록-${fileStamp()}.pdf`,
      image: { type: "jpeg", quality: 0.96 },
      html2canvas: { scale: PDF_RENDER_SCALE, useCORS: true, backgroundColor: "#F7F8FB", logging: false },
      jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
      // avoid-all은 글 전체(.feed)까지 다음 페이지로 밀어 첫 장을 비우므로,
      // 말풍선·카드만 페이지 경계에서 잘리지 않게 한다.
      pagebreak: {
        mode: ["css", "legacy"],
        avoid: [".msg", ".pass-line", ".summary-card", ".conclusion-card", ".conclusion"],
      },
    };
    let pdf = null;
    for (let i = 0; i < chunks.length; i++) {
      if (i > 0) {
        // 새 묶음은 새 페이지 맨 위에서 시작한다 (묶음 경계는 말풍선 사이).
        pdf.addPage();
        setStatus(`회의록을 PDF 파일로 만들고 있어요… (${i + 1}/${chunks.length})`);
      }
      const worker = window.html2pdf()
        .set(pdf ? { ...baseOpts, pdf } : baseOpts)
        .from(chunks[i])
        .toPdf();
      pdf = await worker.get("pdf");
    }
    pdf.save(`AI-비서실-회의록-${fileStamp()}.pdf`);

    setStatus("회의록을 PDF 파일로 저장했어요.");
  } catch (err) {
    console.error("PDF 저장 실패", err);
    alert("PDF 파일을 만들지 못했어요.\n잠시 후 다시 시도하거나 'HTML 저장'을 이용해 주세요.");
    setStatus("PDF 저장에 실패했어요.");
  } finally {
    document.querySelectorAll(".html2pdf__overlay").forEach((el) => el.remove());
    if (styleEl) styleEl.remove();
    btn.disabled = false;
    btn.textContent = label;
    pdfSaving = false;
  }
}

$("#export-pdf-btn")?.addEventListener("click", () => { savePdf(); });

// ------------------------------------------------------------------ 결론 카드

function approvalText(value) {
  if (value === true) return "필요";
  if (typeof value === "string" && value.trim()) return value;
  return "불필요";
}

function conclList(el, lines) {
  el.innerHTML = "";
  if (!lines.length) {
    const span = document.createElement("span");
    span.className = "brief-empty";
    span.textContent = "없음";
    el.appendChild(span);
    return;
  }
  const ul = document.createElement("ul");
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = line;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

$("#conclusion-toggle").addEventListener("click", () => {
  conclusionExpanded = !conclusionExpanded;
  sessionStorage.setItem("ai-office-conclusion-expanded",
    conclusionExpanded ? "1" : "");
  renderConclusion({ latest_conclusion: lastConclusion, ended_meetings: lastEndedMeetings });
});

let lastConclusion = null;
let lastEndedMeetings = [];

function renderConclusion(data) {
  lastConclusion = data.latest_conclusion || null;
  lastEndedMeetings = data.ended_meetings || [];
  const card = data.latest_conclusion;
  const ended = data.ended_meetings || [];
  const lastEnded = ended[ended.length - 1];
  const missing = !!(lastEnded && lastEnded.conclusion_missing &&
    (!card || card.meeting_id !== lastEnded.meeting_id));
  const section = $("#conclusion");
  section.hidden = !card && !missing;
  // 기본 한 줄 접힘: 대화창을 좁히지 않게. 펼침 선택은 세션에 유지.
  $("#conclusion-grid").hidden = !card || !conclusionExpanded;
  $("#conclusion-toggle").setAttribute("aria-expanded",
    String(!!card && conclusionExpanded));
  $("#conclusion-arrow").textContent =
    card && conclusionExpanded ? "▾" : "▸";
  $("#conclusion-missing").hidden = !missing;
  if (!card) {
    $("#conclusion-approval").hidden = true;
    $("#conclusion-summary").textContent = "";
    $("#conclusion-meta").textContent = "";
    return;
  }
  const needApproval = card.approval_needed === true ||
    (typeof card.approval_needed === "string" && card.approval_needed.trim() !== "");
  $("#conclusion-approval").hidden = !needApproval;
  section.classList.toggle("needs-approval", needApproval);
  $("#conclusion-summary").textContent = conclusionExpanded ? "" :
    snippet((card.decided || [])[0] || (card.held || [])[0] ||
            (card.objections || [])[0] || (card.unknowns || [])[0] || "", 60);
  $("#conclusion-meta").textContent =
    `${NAMES[card.source] || card.source} · ${fmtTime(card.created_at)}`;
  conclList($("#concl-decided"), card.decided || []);
  conclList($("#concl-held"), card.held || []);
  conclList($("#concl-objections"), card.objections || []);
  conclList($("#concl-unknowns"), card.unknowns || []);
  conclList($("#concl-owners"),
    Object.entries(card.owners || {}).map(([k, v]) => `${k} — ${v}`));
  const approvalEl = $("#concl-approval");
  approvalEl.innerHTML = "";
  const span = document.createElement("span");
  span.className = needApproval ? "approval-yes" : "brief-empty";
  span.textContent = approvalText(card.approval_needed);
  approvalEl.appendChild(span);
}

function conclusionFeedCard(item) {
  const c = item.conclusion || {};
  const card = document.createElement("div");
  card.className = "conclusion-card";
  const title = document.createElement("div");
  title.className = "summary-title";
  title.textContent = `📌 결론 카드 · ${NAMES[item.source] || item.source} · ${fmtTime(item.created_at)}`;
  const body = document.createElement("div");
  body.className = "summary-body";
  body.textContent =
    `결정된 것: ${(c.decided || []).join(" / ") || "없음"}\n` +
    `보류된 것: ${(c.held || []).join(" / ") || "없음"}\n` +
    `반대 의견: ${(c.objections || []).join(" / ") || "없음"}\n` +
    `미확인: ${(c.unknowns || []).join(" / ") || "없음"}\n` +
    `담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}\n` +
    `대표님 승인 필요: ${approvalText(c.approval_needed)}`;
  card.append(title, body,
    replyButton(item, "결론 카드",
      (c.decided || []).join(" / ") || "결론 카드"));
  return card;
}

// ------------------------------------------------------------------ 안건

const AGENDA_STATUS = { waiting: "대기", active: "진행", done: "완료" };
const AGENDA_NEXT = { waiting: "active", active: "done", done: "waiting" };

// 안건 접기: 모바일은 기본 접힘(대화창 확보), 펼침/접힘 선택은 기기에 유지
function setAgendaCollapsed(collapsed) {
  $("#agenda-body").hidden = collapsed;
  $("#agenda-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#agenda-arrow").textContent = collapsed ? "▸" : "▾";
}
$("#agenda-toggle").addEventListener("click", () => {
  const collapsed = !$("#agenda-body").hidden;
  setAgendaCollapsed(collapsed);
  localStorage.setItem("ai-office-agenda-collapsed", collapsed ? "1" : "0");
});
const agendaPref = localStorage.getItem("ai-office-agenda-collapsed");
if (agendaPref === "1" ||
    (agendaPref === null &&
     window.matchMedia("(max-width: 768px)").matches)) {
  setAgendaCollapsed(true);
}

function renderAgendas(agendas) {
  lastAgendas = agendas;
  if (selectedAgendaId && !agendas.some((a) => a.id === selectedAgendaId)) {
    selectedAgendaId = null;
    sessionStorage.removeItem("ai-office-agenda");
  }
  $("#agenda-count").textContent = agendas.length ? `${agendas.length}건` : "";
  const list = $("#agenda-list");
  list.innerHTML = "";
  if (!agendas.length) {
    const li = document.createElement("li");
    li.className = "agenda-empty";
    li.textContent = "등록된 안건이 없습니다. 아래에서 추가하세요.";
    list.appendChild(li);
  }
  for (const agenda of agendas) {
    const li = document.createElement("li");
    li.className = "agenda-item" +
      (agenda.id === selectedAgendaId ? " selected" : "");
    const badge = document.createElement("span");
    badge.className = `agenda-status ${agenda.status}`;
    badge.textContent = AGENDA_STATUS[agenda.status] || agenda.status;
    const title = document.createElement("span");
    title.className = "agenda-title";
    title.textContent = agenda.title;
    const invitees = agenda.invitees || [];
    if (invitees.length) {
      const inv = document.createElement("span");
      inv.className = "agenda-invitees";
      inv.textContent = "초대: " + invitees.map((a) => NAMES[a] || a).join(" · ");
      title.appendChild(document.createElement("br"));
      title.appendChild(inv);
    }
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "tool agenda-pick";
    pick.textContent = agenda.id === selectedAgendaId
      ? "열려 있음 ✓ (일반 대화로)" : "이 안건 열기";
    pick.addEventListener("click", () => openAgenda(
      agenda.id === selectedAgendaId ? null : agenda.id));
    const cycle = document.createElement("button");
    cycle.type = "button";
    cycle.className = "tool agenda-cycle";
    cycle.textContent = `${AGENDA_STATUS[AGENDA_NEXT[agenda.status]]}으로`;
    cycle.addEventListener("click", async () => {
      try {
        const data = await api("/api/chat/agenda/status", {
          method: "POST",
          body: JSON.stringify({ id: agenda.id,
                                 status: AGENDA_NEXT[agenda.status] }),
        });
        renderAgendas(data.agendas || []);
      } catch (err) { setStatus(err.message); }
    });
    const del = document.createElement("button");
    del.type = "button";
    del.className = "tool danger agenda-delete";
    del.textContent = "🗑️";
    del.title = "목록에서 지우기";
    del.setAttribute("aria-label", `안건 「${agenda.title}」 목록에서 지우기`);
    del.addEventListener("click", async () => {
      if (!window.confirm(
        `「${agenda.title}」 안건을 목록에서 지울까요?\n` +
        "대화 내용은 보존됩니다.")) return;
      del.disabled = true;
      try {
        const data = await api("/api/chat/agenda/delete", {
          method: "POST",
          body: JSON.stringify({ id: agenda.id }),
        });
        const wasOpen = agenda.id === selectedAgendaId;
        if (wasOpen) {
          // 열려 있던 안건을 지우면 일반 대화 화면으로 전환
          selectedAgendaId = null;
          sessionStorage.removeItem("ai-office-agenda");
          clearReplyTarget();
        }
        renderAgendas(data.agendas || []);
        refreshFeed();
        setStatus(wasOpen
          ? "안건을 목록에서 지우고 일반 대화로 돌아왔어요. 대화 내용은 보존돼요."
          : "안건을 목록에서 지웠어요. 대화 내용은 보존돼요.");
      } catch (err) {
        del.disabled = false;
        setStatus(err.message);
      }
    });
    li.append(badge, title, pick, cycle, del);
    list.appendChild(li);
  }
  const selected = agendas.find((a) => a.id === selectedAgendaId);
  const label = $("#agenda-selected");
  label.hidden = !selected;
  label.textContent = selected ? `열린 안건: ${selected.title}` : "";
}

function openAgenda(agendaId) {
  // 안건 전환: 화면은 그 안건 대화만으로 바뀌고, 기존 안건 대화는
  // 그대로 보존돼 다시 열면 복원된다. 초대 비서는 참가자로 켠다.
  selectedAgendaId = agendaId;
  if (agendaId) sessionStorage.setItem("ai-office-agenda", agendaId);
  else sessionStorage.removeItem("ai-office-agenda");
  clearReplyTarget();
  const agenda = lastAgendas.find((a) => a.id === agendaId);
  for (const agent of agenda?.invitees || []) {
    $$(`.toggle[data-agent="${agent}"]`).forEach((b) => b.classList.add("on"));
  }
  renderAgendas(lastAgendas);
  refreshFeed();
  if (agendaId) $("#input").focus();
}

$$(".invite-chip").forEach((btn) =>
  btn.addEventListener("click", () => btn.classList.toggle("on")));

$("#agenda-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#agenda-input");
  const title = input.value.trim();
  if (!title) return;
  const invitees = $$(".invite-chip.on").map((b) => b.dataset.agent);
  try {
    const data = await api("/api/chat/agenda", {
      method: "POST", body: JSON.stringify({ title, invitees }),
    });
    input.value = "";
    lastAgendas = data.agendas || [];
    openAgenda(data.agenda.id);
    const names = invitees.map((a) => NAMES[a]).join(" · ");
    setStatus(names
      ? `안건을 열고 ${names} 님을 초대했어요. 메시지를 보내면 바로 합류해요.`
      : "안건을 추가하고 열었어요.");
  } catch (err) { setStatus(err.message); }
});
