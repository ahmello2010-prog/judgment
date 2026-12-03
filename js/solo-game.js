import { loadCases, distributeRoles, getQuestionsForTarget, evaluateVerdict } from "./offline-engine.js";
import { resolvePerformanceHelp, classifyRole, escapeHtml } from "./improv.js";
import { t, getLanguage, translateCaseTitle, translateCaseDesc, translatePhrase, translateRoleTitle } from "./i18n.js";

const SESSION_KEY = "court_solo_bot_session";
const SOLO_PLAYER_COUNT = 6;
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomDelay = () => 2000 + Math.floor(Math.random() * 4001);
let cases = [];
let state = null;
let pendingAnswer = null;
let selectedCaseId = "";
let setupDifficulty = "normal";

function localized(text) {
    return getLanguage() === "en" ? translatePhrase(text) : text;
}

function saveState() {
    if (!state) return;
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(state)); } catch (_) {}
}

function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
}

function addLog(html) {
    appendLog(html, true);
}

function appendLog(html, persist = false) {
    const entry = document.createElement("div");
    entry.className = "solo-log-entry";
    entry.innerHTML = html;
    $("solo-log").prepend(entry);
    if (persist && state) {
        state.history = Array.isArray(state.history) ? state.history : [];
        state.history.unshift(html);
        saveState();
    }
}

function logText(text, name = "") {
    const lead = name ? `<strong>${escapeHtml(name)}:</strong> ` : "";
    addLog(`${lead}${escapeHtml(localized(text))}`);
}

function getHuman() { return state?.assignments?.[state.humanId] || null; }
function getBots() { return Object.values(state?.assignments || {}).filter((p) => p.isBot); }
function getCandidates() { return Object.values(state?.assignments || {}).filter((p) => p.role_type !== "judge" && p.role_type !== "lawyer"); }
function getSideCrime(card) { return !!(card?.radar_correct_choice || /مصلحة|متورط|جريمة جانبية|تورطت/.test(card?.secret_interest || "")); }

function scoreParts(keys) {
    const cues = [/لوحدي|وحدي|لم أخبر|لم أخبرهم|لا أحد|لا أحتفظ|لا أتذكر|لا أعرف|المفتاح لا|غطيت|أغلقت|منذ أسبوع|نسخة عند|هناك ما يستحق|لا أحب أن|لم أخرج|كنت هناك|اعترفت|حذفت|أخفيت|بدون إذن|دون إذن|غير مسجل/i,
        /alone|didn't tell|no one|do not keep|don't remember|don't know|key never leaves|covered|locked|spare key|hid|deleted|without permission/i];
    const ranked = keys.map((key, index) => {
        const value = String(key || "");
        const lexical = cues.some((re) => re.test(value)) ? 1 : 0;
        // Case writers place concrete admissions and suspicious details toward the first half in many pools.
        const position = keys.length > 1 ? index / (keys.length - 1) : 0.5;
        return { key: value, index, risk: lexical * 1.3 + position * 0.35 };
    }).sort((a, b) => b.risk - a.risk || a.index - b.index);
    const revealing = new Set(ranked.slice(0, Math.ceil(keys.length / 2)).map((x) => x.index));
    return keys.map((key, index) => ({ key: String(key || ""), revealing: revealing.has(index) }));
}

function pickQuestion(target, askerType = "judge") {
    const pool = getQuestionsForTarget(state.activeCase, target, askerType, state.assignments[state.defenseClientUID]?.role_name || "");
    const question = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
    if (question) return question;
    return {
        text: getLanguage() === "en"
            ? `Explain your movements around ${target.role_name} and what you remember from that day.`
            : `اشرح تحركاتك المرتبطة بـ${target.role_name} وما تتذكره من ذلك اليوم.`,
        performance: getLanguage() === "en" ? "Answer briefly and stay consistent with your public story." : "أجب باختصار والتزم بقصتك المعلنة.",
        keys: getLanguage() === "en"
            ? ["I was following my routine", "I don't remember the exact time", "Someone else had access", "I was somewhere else", "I went alone", "I did not tell anyone", "I changed the lock", "There is no record"]
            : ["كنت أتصرف كالمعتاد", "لا أتذكر التوقيت بدقة", "كان لغيري حق الدخول", "كنت في مكان آخر", "ذهبت وحدي", "لم أخبر أحداً", "غيّرت القفل", "لا يوجد سجل"],
        target_role: target.role_name
    };
}

function botReply(target, question) {
    const help = resolvePerformanceHelp({ type: "question", item: question, roleCard: target, allowFallback: true });
    const effects = scoreParts(help.keys);
    const revealChance = state.difficulty === "easy" ? 0.42 : state.difficulty === "hard" ? 0.12 : 0.25;
    const reveals = Math.random() < Math.max(0.06, revealChance + (target.is_guilty ? 0.38 : -0.12));
    const options = effects.filter((item) => item.revealing === reveals);
    return { answer: options[Math.floor(Math.random() * options.length)] || effects[0] };
}

async function runBotDiscussion(rounds = 1) {
    const targets = getBots().filter((p) => p.role_type !== "judge" && p.role_type !== "lawyer");
    if (!targets.length) return;
    const judge = Object.values(state.assignments).find((p) => p.role_type === "judge");
    for (let i = 0; i < rounds; i++) {
        const target = targets[Math.floor(Math.random() * targets.length)];
        const question = pickQuestion(target, "judge");
        const reply = botReply(target, question);
        addLog(`<strong>${escapeHtml(judge?.playerName || t("solo.court"))}</strong> ${escapeHtml(t("solo.thinking"))}`);
        await sleep(randomDelay());
        state.turns = (state.turns || 0) + 1;
        state.observations[target.playerId] = (state.observations[target.playerId] || 0) + (reply.answer.revealing ? 1 : -0.25);
        logText(`${t("solo.question_label")}: ${question.text}`);
        logText(`${reply.answer.key} (${t(reply.answer.revealing ? "solo.revealing_key" : "solo.evasive_key")})`, target.playerName);
        saveState();
    }
}

function renderSetup() {
    const casePicker = $("solo-case-picker");
    const casePickerWasOpen = casePicker.open;
    const caseList = $("solo-case-options");
    caseList.innerHTML = "";
    cases.forEach((item) => {
        const li = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.caseId = String(item.id);
        button.setAttribute("aria-pressed", String(String(item.id) === selectedCaseId));
        button.textContent = `${item.id}. ${translateCaseTitle(item.id, item.title)}`;
        button.addEventListener("click", () => {
            selectedCaseId = String(item.id);
            casePicker.open = false;
            renderSetup();
        });
        li.appendChild(button);
        caseList.appendChild(li);
    });
    const selectedCase = cases.find((item) => String(item.id) === selectedCaseId);
    $("solo-case-summary").textContent = selectedCase
        ? `${itemCaseLabel(selectedCase)}`
        : t("solo.choose_case");
    casePicker.open = casePickerWasOpen;

    const difficultyList = $("solo-difficulty-options");
    difficultyList.innerHTML = "";
    ["easy", "normal", "hard"].forEach((difficulty) => {
        const li = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.difficulty = difficulty;
        button.setAttribute("role", "radio");
        button.setAttribute("aria-checked", String(setupDifficulty === difficulty));
        button.setAttribute("aria-pressed", String(setupDifficulty === difficulty));
        button.textContent = t(`solo.${difficulty}`);
        button.addEventListener("click", () => {
            setupDifficulty = difficulty;
            renderSetup();
        });
        li.appendChild(button);
        difficultyList.appendChild(li);
    });
}

function itemCaseLabel(item) {
    return `${item.id}. ${translateCaseTitle(item.id, item.title)}`;
}

function renderRoleAndRoster() {
    const human = getHuman();
    const en = getLanguage() === "en";
    $("solo-exposure-panel").style.display = human.role_type === "judge" || human.role_type === "lawyer" ? "none" : "block";
    const roleLabel = translateRoleTitle(human.role_name);
    const publicStory = localized(human.public_story || "");
    const secret = localized(human.secret_interest || "");
    $("solo-role-card").innerHTML = `
        <strong>${en ? "Your role" : "دورك"}: ${escapeHtml(roleLabel)}</strong>
        <details><summary>${escapeHtml(t("solo.public_story"))}</summary><p>${escapeHtml(publicStory)}</p></details>
        <details><summary>${escapeHtml(t("solo.secret_story"))}</summary><p>${escapeHtml(secret)}</p></details>`;
    $("solo-roster").innerHTML = "";
    Object.values(state.assignments).forEach((p) => {
        const chip = document.createElement("span");
        chip.className = "solo-player";
        chip.textContent = `${p.playerName}${p.isBot ? " 🤖" : ` ${en ? "(you)" : "(أنت)"}`}`;
        $("solo-roster").appendChild(chip);
    });
}

function showGame() {
    const item = cases.find((c) => String(c.id) === String(state.caseId));
    if (!item) return;
    state.activeCase = item;
    $("solo-setup").style.display = "none";
    $("solo-game").style.display = "flex";
    renderCaseHeader(item);
    renderRoleAndRoster();
    $("solo-log").innerHTML = "";
    [...(state.history || [])].reverse().forEach((line) => appendLog(line, false));
    updateMeter();
    renderAction();
}

function renderCaseHeader(item = state?.activeCase) {
    if (!item) return;
    $("solo-case-title").textContent = `${t("solo.case_label")}: ${translateCaseTitle(item.id, item.title)}`;
    $("solo-case-desc").textContent = translateCaseDesc(item.id, item.description || "");
}

function updateMeter() {
    const value = Math.max(0, Math.min(100, Number(state.exposure || 50)));
    $("solo-meter-marker").style.right = `${value}%`;
    const meter = $("solo-meter");
    meter.dataset.left = getLanguage() === "en" ? "Deceptive" : "مخادع";
    meter.dataset.right = getLanguage() === "en" ? "Exposed" : "مفضوح";
}

function createPlayerChoiceList(id, players, selectedId, onSelect) {
    const list = document.createElement("ul");
    list.id = id;
    list.className = "solo-choice-list";
    list.setAttribute("role", "list");
    players.forEach((player) => {
        const li = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.playerId = player.playerId;
        button.setAttribute("aria-pressed", String(player.playerId === selectedId));
        button.textContent = player.playerName;
        button.addEventListener("click", () => onSelect(player.playerId));
        li.appendChild(button);
        list.appendChild(li);
    });
    return list;
}

function renderAction() {
    const human = getHuman();
    const action = $("solo-role-action");
    action.innerHTML = "";
    if (state.isCompleted) return;
    const en = getLanguage() === "en";
    if (human.role_type === "judge") {
        const questionLabel = document.createElement("strong");
        questionLabel.textContent = en ? "Choose a player to question" : "اختر لاعباً لاستجوابه";
        action.appendChild(questionLabel);
        const questionTargets = getCandidates().filter((p) => p.isBot);
        action.appendChild(createPlayerChoiceList("solo-target-options", questionTargets, state.judgeQuestionTargetId, (id) => {
            state.judgeQuestionTargetId = id;
            saveState();
            renderAction();
        }));
        const ask = document.createElement("button"); ask.className = "solo-btn"; ask.textContent = en ? "Ask a question" : "وجّه سؤالاً";
        ask.disabled = state.turns >= 6 || !state.judgeQuestionTargetId;
        ask.onclick = () => runJudgeQuestion(state.judgeQuestionTargetId);
        action.appendChild(ask);
        const verdictWrap = document.createElement("div"); verdictWrap.className = "solo-verdict-grid";
        const verdictLabel = document.createElement("strong");
        verdictLabel.textContent = en ? "Choose a verdict target" : "اختر المتهم للحكم";
        verdictWrap.appendChild(verdictLabel);
        verdictWrap.appendChild(createPlayerChoiceList("solo-verdict-targets", getCandidates(), state.judgeVerdictTargetId, (id) => {
            state.judgeVerdictTargetId = id;
            saveState();
            renderAction();
        }));
        const convict = document.createElement("button"); convict.className = "solo-btn"; convict.textContent = en ? "Convict" : "إدانة"; convict.disabled = state.turns < 2 || !state.judgeVerdictTargetId; convict.onclick = () => finishGame(state.judgeVerdictTargetId, true);
        const acquit = document.createElement("button"); acquit.className = "solo-btn solo-secondary"; acquit.textContent = en ? "Acquit" : "براءة"; acquit.disabled = state.turns < 2 || !state.judgeVerdictTargetId; acquit.onclick = () => finishGame(state.judgeVerdictTargetId, false);
        verdictWrap.append(convict, acquit); action.appendChild(verdictWrap);
        const note = document.createElement("small"); note.textContent = en ? `Interrogations: ${state.turns || 0} / 2 minimum` : `الاستجوابات: ${state.turns || 0} (الحد الأدنى 2)`; action.appendChild(note);
        return;
    }

    if (human.role_type === "lawyer" && /دفاع/.test(human.role_name)) {
        const p = document.createElement("p"); p.textContent = en ? "Your role is to challenge evidence and protect the client from a rushed verdict." : "دورك اختبار الأدلة وحماية موكلك من الحكم المتسرع."; action.appendChild(p);
        action.appendChild(createPlayerChoiceList("solo-defense-targets", getCandidates().filter((b) => b.isBot), state.defenseTargetId, (id) => {
            state.defenseTargetId = id;
            saveState();
            renderAction();
        }));
        const defend = document.createElement("button"); defend.className="solo-btn"; defend.textContent=en?"Make a defense argument":"قدّم مرافعة دفاع"; defend.disabled=!!state.defenseUsed || !state.defenseTargetId;
        defend.onclick=()=>{ const targetId=state.defenseTargetId; if(!targetId)return; state.defenseUsed=true;state.botVotePending=true; state.adjustments[targetId]=(state.adjustments[targetId]||0)-0.22; logText(en?`The defense challenged the evidence against ${state.assignments[targetId].playerName}.`:`اعترض الدفاع على قوة الأدلة ضد ${state.assignments[targetId].playerName}.`); defend.disabled=true; runBotVote(); };
        action.appendChild(defend); return;
    }
    if (human.role_type === "lawyer") {
        const p = document.createElement("p"); p.textContent = en ? "Choose the suspect you think is guilty and submit your accusation." : "اختر المشتبه به الذي تراه الجاني وقدّم اتهامك للمحكمة."; action.appendChild(p);
        action.appendChild(createPlayerChoiceList("solo-prosecutor-targets", getCandidates().filter((b)=>b.isBot), state.prosecutorTargetId, (id) => {
            state.prosecutorTargetId = id;
            saveState();
            renderAction();
        }));
        const accuse = document.createElement("button"); accuse.className="solo-btn"; accuse.textContent=en?"Submit accusation":"اعتمد الاتهام"; accuse.disabled=!!state.accusationUsed || !state.prosecutorTargetId;
        accuse.onclick=()=>{const targetId=state.prosecutorTargetId;if(!targetId)return;state.accusationUsed=true;state.botVotePending=true;state.accusationTarget=targetId;logText(en?`Prosecution accuses ${state.assignments[targetId].playerName}.`:`الادعاء يتهم ${state.assignments[targetId].playerName}.`);accuse.disabled=true;runBotVote();}; action.appendChild(accuse); return;
    }
    const p = document.createElement("p"); p.textContent = en ? "The court will question you. Answer using at least one of the listed improv keys." : "المحكمة هتستجوبك. لازم إجابتك تتضمن مفتاح ارتجال واحد على الأقل من القائمة."; action.appendChild(p);
    const start = document.createElement("button"); start.className = "solo-btn"; start.textContent = en ? "Start the hearing" : "ابدأ الجلسة"; start.disabled=!!state.started;
    start.onclick=async()=>{state.started=true;state.botDiscussionRounds=1;saveState();await runBotDiscussion(1);startHumanInterrogation(0);}; action.appendChild(start);
}

async function runJudgeQuestion(targetId) {
    if (!targetId) return;
    const target = state.assignments[targetId];
    const question = pickQuestion(target, "judge");
    const reply = botReply(target, question);
    const wait = randomDelay();
    addLog(`<strong>${escapeHtml(target.playerName)}</strong> ${escapeHtml(t("solo.thinking"))}`);
    await sleep(wait);
    state.turns = (state.turns || 0) + 1;
    state.observations[targetId] = (state.observations[targetId] || 0) + (reply.answer.revealing ? 1 : -0.25);
    logText(`${getLanguage()==="en"?"Question":"السؤال"}: ${question.text}`);
    logText(`${reply.answer.key} (${t(reply.answer.revealing ? "solo.revealing_key" : "solo.evasive_key")})`, target.playerName);
    saveState(); renderAction();
}

function startHumanInterrogation(index) {
    if (index >= 2) { runBotVote(); return; }
    const human = getHuman();
    const question = pickQuestion(human, "judge");
    openAnswer(question, index);
}

function openAnswer(question, index) {
    const human = getHuman();
    const help = resolvePerformanceHelp({ type: "question", item: question, roleCard: human, allowFallback: true });
    const effects = scoreParts(help.keys);
    pendingAnswer = { question, index, effects };
    const en = getLanguage() === "en";
    $("solo-question-title").textContent = en ? `${index + 1}/2 · Court question` : `${index + 1}/2 · سؤال المحكمة`;
    $("solo-question-text").textContent = localized(question.text || "");
    $("solo-performance").textContent = localized(help.performance || "");
    $("solo-answer-text").value = "";
    $("solo-answer-error").textContent = "";
    const keys = $("solo-answer-keys"); keys.innerHTML = "";
    effects.forEach((item) => {
        const btn = document.createElement("button"); btn.type="button"; btn.className="solo-key";
        btn.innerHTML = `<small>${item.revealing ? (en ? "revealing clue" : "مفتاح كاشف") : (en ? "evasive clue" : "مفتاح مراوغة")}</small>${escapeHtml(localized(item.key))}`;
        btn.addEventListener("click",()=>{ $("solo-answer-text").value += `${$("solo-answer-text").value ? " " : ""}${localized(item.key)}`; btn.classList.add("is-selected"); $("solo-answer-text").focus(); });
        keys.appendChild(btn);
    });
    $("solo-answer-modal").style.display="flex";
    setTimeout(()=>$("solo-answer-text").focus(),0);
}

$("solo-submit-answer").addEventListener("click", () => {
    if (!pendingAnswer) return;
    const answer = $("solo-answer-text").value.trim();
    const selected = pendingAnswer.effects.filter((x) => answer.includes(localized(x.key)) || answer.includes(x.key));
    if (!answer || !selected.length) { $("solo-answer-error").textContent=t("solo.answer_error"); return; }
    const revealed = selected.some((x)=>x.revealing);
    const human = getHuman();
    state.exposure = Math.max(0,Math.min(100,(state.exposure ?? 50)+(revealed?16:-11)));
    state.humanAnswerCount=(state.humanAnswerCount||0)+1;
    $("solo-answer-modal").style.display="none";
    $("solo-meter-marker").style.right=`${state.exposure}%`;
    addLog(`<strong>${escapeHtml(human.playerName)}:</strong> ${escapeHtml(answer)}`);
    logText(revealed ? t("solo.exposed_response") : t("solo.evasive_response"));
    pendingAnswer=null;
    if (state.humanAnswerCount >= 2) state.botVotePending=true;
    saveState();
    if (state.humanAnswerCount < 2) setTimeout(()=>startHumanInterrogation(state.humanAnswerCount),randomDelay());
    else setTimeout(runBotVote,randomDelay());
});

function suspectScore(card) {
    let score = card.is_guilty ? 0.42 : getSideCrime(card) ? 0.16 : 0.04;
    score += (state.observations[card.playerId] || 0) * 0.17;
    score += state.adjustments[card.playerId] || 0;
    if (card.playerId === state.humanId) score += ((state.exposure ?? 50)-50)/250;
    if (card.playerId === state.accusationTarget) score += 0.18;
    return Math.max(0,Math.min(0.95,score));
}

function runBotVote() {
    if (state.isCompleted) return;
    if (getHuman().role_type !== "judge" && (state.botDiscussionRounds || 0) < 3) {
        const remaining = 3 - (state.botDiscussionRounds || 0);
        state.botDiscussionRounds = 3;
        saveState();
        runBotDiscussion(remaining).then(() => runBotVote());
        return;
    }
    const bots = getBots();
    const candidates = getCandidates();
    if (!candidates.length) return;
    const voteCounts = {};
    const randomRate = state.difficulty === "easy" ? 0.38 : state.difficulty === "hard" ? 0.1 : 0.22;
    bots.forEach((bot) => {
        const pool = candidates.filter((x) => x.playerId !== bot.playerId);
        if (!pool.length) return;
        const ranked = [...pool].sort((a,b)=>suspectScore(b)-suspectScore(a));
        const pick = Math.random() < randomRate ? pool[Math.floor(Math.random()*pool.length)] : ranked[0];
        voteCounts[pick.playerId]=(voteCounts[pick.playerId]||0)+1;
    });
    const ordered = Object.entries(voteCounts).sort((a,b)=>b[1]-a[1]);
    let targetId = ordered[0]?.[0] || candidates[0].playerId;
    const human = getHuman();
    if (human.role_type === "judge") {
        logText(t("solo.ready_for_verdict"));
        return;
    }
    // If the vote would end the case on an obvious tie, use suspicion as the tie-breaker.
    const tied = ordered.filter((x)=>x[1]===ordered[0]?.[1]).map((x)=>x[0]);
    if(tied.length>1) targetId=tied.sort((a,b)=>suspectScore(state.assignments[b])-suspectScore(state.assignments[a]))[0];
    state.botVotePending=false;
    state.voteCounts=voteCounts;
    saveState();
    logText(`${t("solo.bot_vote")}: ${state.assignments[targetId].playerName}`);
    finishGame(targetId,true,true);
}

function finishGame(targetId, convicted, byBots = false) {
    if (!targetId || state.isCompleted) return;
    const outcome = evaluateVerdict(targetId, state.assignments, state.activeCase, convicted);
    if (!outcome) return;
    state.isCompleted=true;
    state.botVotePending=false;
    state.verdictResult=outcome;
    state.finalDisplay={targetId,convicted,byBots};
    saveState();
    renderFinishedGame();
}

function renderFinishedGame() {
    if (!state?.finalDisplay) return;
    const {targetId,convicted,byBots}=state.finalDisplay;
    const target=state.assignments[targetId];
    const guilty=Object.values(state.assignments).find((p)=>p.is_guilty);
    const correct=convicted ? !!target.is_guilty : !target.is_guilty;
    const en=getLanguage()==="en";
    const title=correct ? (en?"The court reached the right result.":"وصلت المحكمة إلى النتيجة الصحيحة.") : (en?"The court was misled.":"نجح التضليل وأخطأت المحكمة.");
    const text=convicted
        ? (en?`The bots accused ${target.playerName}. The real culprit was ${guilty?.playerName}.`:`اتهمت البوتات ${target.playerName}. الجاني الحقيقي هو ${guilty?.playerName}.`)
        : (en?`${target.playerName} was acquitted. The real culprit was ${guilty?.playerName}.`:`تمت تبرئة ${target.playerName}. الجاني الحقيقي هو ${guilty?.playerName}.`);
    $("solo-result").hidden=false;
    $("solo-result").style.background=correct?"rgba(39,174,96,.2)":"rgba(238,82,83,.2)";
    $("solo-result").innerHTML=`<strong>${escapeHtml(title)}</strong><br>${escapeHtml(text)}<br><small>${byBots?(en?"Bot vote":"تصويت البوتات"): (en?"Your verdict":"حكمك")}</small><br><button id="solo-new-round" class="solo-btn" style="margin-top:9px">${escapeHtml(t("solo.new_round"))}</button>`;
    $("solo-new-round").addEventListener("click",()=>{clearSession();location.reload();});
    if (!state.rolesLogged) {
        state.rolesLogged=true;
        logText(t("solo.roles_revealed"));
        Object.values(state.assignments).forEach((p)=>logText(`${translateRoleTitle(p.role_name)} — ${p.secret_interest}`,p.playerName));
    }
    $("solo-role-action").innerHTML=`<p>${escapeHtml(t("solo.game_over"))}</p>`;
    saveState();
}

async function startGame() {
    const caseId=selectedCaseId;
    const activeCase=cases.find((c)=>String(c.id)===caseId);
    if(!activeCase){$("solo-setup-error").textContent=t("solo.choose_case_error");return;}
    const count=SOLO_PLAYER_COUNT;
    const required=Math.max(3,Number(activeCase.required_players)||3);
    if(count<required){$("solo-setup-error").textContent=t("solo.case_players_error").replace("{count}",required);return;}
    const max=(count>=5?4:3)+(activeCase.suspects_pool||[]).length;
    if(count>max){$("solo-setup-error").textContent=t("solo.case_max_error").replace("{count}",max);return;}
    const humanId="human_player";
    const name=$("solo-player-name").value.trim()||t("solo.you");
    const players=[{id:humanId,name,pin:"",isBot:false}];
    const botNames=[t("solo.bot_name_1"),t("solo.bot_name_2"),t("solo.bot_name_3"),t("solo.bot_name_4"),t("solo.bot_name_5"),t("solo.bot_name_6"),t("solo.bot_name_7"),t("solo.bot_name_8"),t("solo.bot_name_9")];
    for(let i=1;i<count;i++) players.push({id:`bot_${i}`,name:botNames[i-1]||`${t("solo.bot")} ${i}`,pin:"",isBot:true});
    try {
        const {assignments,defenseClientUID}=distributeRoles(activeCase,players);
        state={mode:"solo_bots",caseId:activeCase.id,activeCase,assignments,humanId,defenseClientUID,difficulty:setupDifficulty,turns:0,humanAnswerCount:0,exposure:50,observations:{},adjustments:{},history:[],started:false,isCompleted:false};
        saveState(); showGame();
    } catch(e) { $("solo-setup-error").textContent=e.message||t("solo.start_error"); }
}

async function init() {
    $("solo-home-link").addEventListener("click",clearSession);
    $("solo-start").addEventListener("click",startGame);
    try { cases=await loadCases(); } catch (_) { $("solo-setup-error").textContent=t("solo.load_error"); }
    renderSetup();
    let saved=null;
    try { saved=JSON.parse(localStorage.getItem(SESSION_KEY)||"null"); } catch (_) {}
    if(saved?.mode==="solo_bots"&&saved.caseId){
        const activeCase=cases.find((c)=>String(c.id)===String(saved.caseId));
        if(activeCase){
            state=saved;state.activeCase=activeCase;showGame();
            if(state.isCompleted) renderFinishedGame();
            else if(getHuman()?.role_type!=="judge") {
                if(state.botVotePending) setTimeout(runBotVote,250);
                else if(state.started) setTimeout(()=>startHumanInterrogation(state.humanAnswerCount||0),250);
            }
        }
        else clearSession();
    }
    window.addEventListener("court_language_changed",()=>{
        if(!state) renderSetup(); else {renderCaseHeader();renderRoleAndRoster();updateMeter();renderAction();}
    });
    window.addEventListener("pageshow",(event)=>{
        try { if(event.persisted && state && !localStorage.getItem(SESSION_KEY)) location.reload(); } catch (_) {}
    });
}

init();
