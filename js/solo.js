// ==========================================================================
// 🤖 js/solo.js — محرك الوضع الفردي "العب ضد بوتات" (المرحلة الأولى: التجهيز والهيكل)
// يعمل محلياً بالكامل بدون Firebase ويعتمد على offline-engine.js و improv.js و i18n.js
// ==========================================================================

import {
    loadCases,
    getQuestionsForTarget,
    saveOfflineSession,
    loadOfflineSession,
    clearOfflineSession,
    SOLO_SESSION_STORAGE_KEY
} from "./offline-engine.js";
import { resolvePerformanceHelp, escapeHtml } from "./improv.js";
import { t, translateCaseTitle, translateRoleTitle, applyTranslations } from "./i18n.js";
import "./transitions.js";

export const SOLO_MIN_PLAYERS = 3;
export const SOLO_MAX_PLAYERS = 10;
export const INITIAL_SUSPICION_SCORE = 50;

export const SOLO_ROLE_CHOICES = [
    "random",
    "judge",
    "defense_lawyer",
    "court_member",
    "real_guilty",
    "side_crime",
    "general_suspect"
];

export const SOLO_DIFFICULTIES = ["easy", "medium", "hard"];

const ARABIC_STOP_WORDS = new Set([
    "على",
    "إلى",
    "الى",
    "عن",
    "من",
    "في",
    "هذا",
    "هذه",
    "ذلك",
    "تلك",
    "التي",
    "الذي",
    "كان",
    "كانت",
    "ليس",
    "غير",
    "دون",
    "بعد",
    "قبل",
    "عند",
    "مع",
    "بين",
    "حتى",
    "لأن",
    "لان",
    "أنه",
    "انه",
    "أنها",
    "انها",
    "كل",
    "أي",
    "اي",
    "هو",
    "هي",
    "أنا",
    "انا",
    "أنت",
    "انت",
    "نحن",
    "هم",
    "لم",
    "لن",
    "قد",
    "ما",
    "لا",
    "the",
    "and",
    "for",
    "with",
    "that",
    "this",
    "from"
]);

function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

/**
 * تحديد ما إذا كان الدور يندرج تحت فئة المتهمين (يظهر له شريط الشبهة)
 */
export function isSuspectRole(roleCard) {
    if (!roleCard) return false;
    return roleCard.role_type === "suspect" || roleCard.role_type === "innocent_impostor";
}

/**
 * تطبيع النص العربي/اللاتيني لتسهيل مطابقة مفاتيح الارتجال
 */
export function normalizeTextForKeyMatch(text) {
    return String(text || "")
        .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
        .replace(/[أإآ]/g, "ا")
        .replace(/ة/g, "ه")
        .replace(/ى/g, "ي")
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

/**
 * قراءة مفتاح الارتجال ونوعه (escape / reveal) دون أي تخمين.
 * إذا لم يحتوي المفتاح على حقل النوع في ملف القضايا يتم إصدار تنبيه واضح في الكونسول.
 */
export function parseImprovKey(rawKey, contextLabel = "") {
    if (rawKey && typeof rawKey === "object") {
        const text = String(rawKey.text || rawKey.label || rawKey.key || "").trim();
        const rawType = rawKey.type || rawKey.key_type || rawKey.effect || null;
        const normalizedType = rawType ? String(rawType).trim().toLowerCase() : "";

        if (normalizedType === "escape" || normalizedType === "هروب") {
            return { text, type: "escape" };
        }
        if (normalizedType === "reveal" || normalizedType === "كاشف") {
            return { text, type: "reveal" };
        }

        console.warn(
            `[Solo] مفتاح الارتجال "${text}"${contextLabel ? ` (${contextLabel})` : ""} لا يحتوي على نوع صالح (escape/reveal). لن يتم تخمين النوع.`
        );
        return { text, type: null };
    }

    const text = String(rawKey || "").trim();
    if (text) {
        console.warn(
            `[Solo] مفتاح الارتجال "${text}"${contextLabel ? ` (${contextLabel})` : ""} لا يحتوي على علامة نوع (هروب/كاشف) في بيانات القضية. لن يتم تخمين النوع.`
        );
    }
    return { text, type: null };
}

/**
 * التحقق من احتواء إجابة اللاعب على مفتاح ارتجال واحد على الأقل (كلمة أو جملة منه)
 */
export function validateAnswerHasImprovKey(answerText, parsedKeys = []) {
    const normalizedAnswer = normalizeTextForKeyMatch(answerText);
    if (!normalizedAnswer) {
        return { valid: false, matchedKeys: [] };
    }

    const answerWords = new Set(normalizedAnswer.split(" ").filter(Boolean));
    const matchedKeys = [];

    for (const keyObj of parsedKeys) {
        const keyText = typeof keyObj === "string" ? keyObj : keyObj?.text || "";
        const normalizedKey = normalizeTextForKeyMatch(keyText);
        if (!normalizedKey) continue;

        let matched = false;
        if (normalizedAnswer.includes(normalizedKey)) {
            matched = true;
        } else {
            const tokens = normalizedKey.split(" ").filter((word) => word.length >= 3 && !ARABIC_STOP_WORDS.has(word));
            if (tokens.some((token) => answerWords.has(token))) {
                matched = true;
            }
        }

        if (matched) {
            matchedKeys.push(typeof keyObj === "string" ? { text: keyText, type: null } : keyObj);
        }
    }

    return {
        valid: matchedKeys.length > 0,
        matchedKeys
    };
}

/**
 * دالة منفصلة ومستقلة لحساب "درجة الشبهة" (0 = مخادع .. 100 = مفضوح).
 * القيمة الحالية مبدئية وبسيطة ليسهل تعديل المعادلة في مرحلة لاحقة.
 */
export function calculateSuspicionScore(currentScore = INITIAL_SUSPICION_SCORE, matchedKeys = []) {
    const safeCurrent = Math.max(0, Math.min(100, Number(currentScore) || 0));
    let delta = 0;

    for (const keyObj of matchedKeys) {
        if (keyObj?.type === "escape") {
            delta -= 12;
        } else if (keyObj?.type === "reveal") {
            delta += 15;
        }
    }

    const suspicionScore = Math.max(0, Math.min(100, safeCurrent + delta));
    let outcome = "neutral";
    if (delta < 0) outcome = "evaded";
    else if (delta > 0) outcome = "exposed";

    return {
        suspicionScore,
        delta,
        outcome
    };
}

/**
 * دالة فاضية جاهزة لمنطق ردود البوت نفسه (مين يقول إيه) — تُستكمل في مرحلة قادمة.
 */
export function generateBotReply(/* botPlayer, promptContext, sessionState */) {
    // TODO: تنفيذ منطق ردود البوتات حسب الدور ومستوى الصعوبة في المرحلة القادمة
    return null;
}

/**
 * بناء بطاقة دور مفردة من بيانات القضية
 */
function buildCardForSlot(activeCase, slotKind, unusedSuspects) {
    const pool = activeCase.roles_pool || {};

    if (slotKind === "judge") {
        return {
            role_name: pool.judge?.role_name || "القاضي المحقق",
            public_story: pool.judge?.public_story || "",
            secret_interest: pool.judge?.secret_interest || "إدارة التحقيق والوصول للحقيقة.",
            is_guilty: false,
            role_type: "judge",
            soloRoleCategory: "judge",
            radar_choices: [],
            radar_correct_choice: null,
            claims: [],
            character_context: pool.judge?.character_context || null
        };
    }

    if (slotKind === "defense_lawyer") {
        return {
            role_name: pool.defense_lawyer?.role_name || "محامي الدفاع",
            public_story: pool.defense_lawyer?.public_story || "",
            secret_interest: pool.defense_lawyer?.secret_interest || "حماية موكلك وتبرئته بكافة الثغرات.",
            is_guilty: false,
            role_type: "lawyer",
            soloRoleCategory: "defense_lawyer",
            radar_choices: [],
            radar_correct_choice: null,
            claims: [],
            character_context: pool.defense_lawyer?.character_context || null
        };
    }

    if (slotKind === "court_member") {
        return {
            role_name: "محامي الادعاء بالحق المدني",
            public_story:
                "أنا هنا لتمثيل الضحية والمطالبة بالقصاص العادل وإدانة الجاني الحقيقي بكل قوة أمام المحكمة.",
            secret_interest: "كشف الثغرات المصلحية وإدانة الجاني.",
            is_guilty: false,
            role_type: "lawyer",
            soloRoleCategory: "court_member",
            radar_choices: [],
            radar_correct_choice: null,
            claims: [],
            character_context: {
                what_you_know: "أنت محامي الادعاء، مهمتك توجيه الأسئلة وإبراز الأدلة الجنائية لإدانة القاتل الحقيقي.",
                what_you_hide: "لا تخفي سراً شخصياً؛ مصلحتك هي كشف الجاني وإسقاط محاولات التضليل.",
                acting_goal: "حاصر المشتبه بهم بالأسئلة والأدلة وأثبت تهمة القتل."
            }
        };
    }

    if (slotKind === "real_guilty") {
        return {
            role_name: pool.real_guilty?.role_name || "المتهم الرئيسي الجاني",
            public_story: pool.real_guilty?.public_story || "",
            secret_interest: pool.real_guilty?.secret_interest || "تضليل العدالة تماماً لتنجو بجريمتك.",
            is_guilty: true,
            role_type: "suspect",
            soloRoleCategory: "real_guilty",
            radar_choices: pool.real_guilty?.radar_choices || [],
            radar_correct_choice: null,
            claims: pool.real_guilty?.claims || [],
            character_context: pool.real_guilty?.character_context || null
        };
    }

    if (slotKind === "general_suspect") {
        const picked = unusedSuspects.pop() || {};
        const wrongOnly = (picked.radar_choices || []).filter((ch) => ch !== picked.radar_correct_choice);
        return {
            role_name: picked.role_name || "مشتبه به عام",
            public_story: picked.public_story || "",
            secret_interest:
                "أنت متهم عام بريء من الجريمة الكبرى، ومهمتك الدفاع عن نفسك ومناورة الأسئلة دون كشف أي ثغرة.",
            is_guilty: false,
            role_type: "innocent_impostor",
            soloRoleCategory: "general_suspect",
            radar_choices: wrongOnly.length > 0 ? wrongOnly : picked.radar_choices || [],
            radar_correct_choice: null,
            claims: picked.claims || [],
            character_context: picked.character_context || null
        };
    }

    // side_crime
    const suspectCard = unusedSuspects.pop() || {};
    return {
        role_name: suspectCard.role_name || "مشتبه به",
        public_story: suspectCard.public_story || "",
        secret_interest: suspectCard.secret_interest || "",
        is_guilty: false,
        role_type: "suspect",
        soloRoleCategory: "side_crime",
        radar_choices: suspectCard.radar_choices || [],
        radar_correct_choice: suspectCard.radar_correct_choice || null,
        claims: suspectCard.claims || [],
        character_context: suspectCard.character_context || null
    };
}

/**
 * توزيع الأدوار للوضع الفردي مع دعم أي عدد لاعبين مسموح (3..10 ووفق حد القضية) وأي دور يختاره اللاعب.
 */
export function distributeSoloRoles(activeCase, totalPlayers, humanRoleChoice = "random") {
    if (!activeCase) {
        throw new Error("Case data is required.");
    }

    const minReq = Math.max(SOLO_MIN_PLAYERS, Number(activeCase.required_players) || SOLO_MIN_PLAYERS);
    const suspectsSource = Array.isArray(activeCase.suspects_pool) ? activeCase.suspects_pool : [];
    const maxSupported = Math.min(SOLO_MAX_PLAYERS, 4 + suspectsSource.length);
    const count = Number(totalPlayers);

    if (!Number.isFinite(count) || count < minReq || count > maxSupported) {
        throw new Error(`Invalid player count ${totalPlayers} (allowed: ${minReq}-${maxSupported}).`);
    }

    const unusedSuspects = shuffleInPlace([...suspectsSource]);
    const roleChoice = SOLO_ROLE_CHOICES.includes(humanRoleChoice) ? humanRoleChoice : "random";

    let seatKinds = [];

    if (count === 3) {
        if (roleChoice === "judge" || roleChoice === "defense_lawyer") {
            const thirdOptions = ["real_guilty", "side_crime", "general_suspect"];
            const third = thirdOptions[Math.floor(Math.random() * thirdOptions.length)];
            seatKinds = ["judge", "defense_lawyer", third];
        } else if (roleChoice === "court_member") {
            const third = Math.random() < 0.5 ? "real_guilty" : "side_crime";
            seatKinds = ["judge", "court_member", third];
        } else if (roleChoice === "real_guilty" || roleChoice === "side_crime" || roleChoice === "general_suspect") {
            seatKinds = ["judge", "defense_lawyer", roleChoice];
        } else {
            const thirdOptions = ["real_guilty", "side_crime", "general_suspect"];
            const third = thirdOptions[Math.floor(Math.random() * thirdOptions.length)];
            seatKinds = ["judge", "defense_lawyer", third];
        }
    } else if (count === 4) {
        if (roleChoice === "court_member") {
            seatKinds = ["judge", "defense_lawyer", "real_guilty", "court_member"];
        } else if (roleChoice === "general_suspect") {
            seatKinds = ["judge", "defense_lawyer", "real_guilty", "general_suspect"];
        } else {
            seatKinds = ["judge", "defense_lawyer", "real_guilty", "side_crime"];
        }
    } else {
        // 5..10 لاعبين: قاضي + محامي دفاع + الجاني الحقيقي + عضو محكمة + مشتبهين
        seatKinds = ["judge", "defense_lawyer", "real_guilty", "court_member"];
        const extraSlots = count - 4;
        for (let i = 0; i < extraSlots; i++) {
            if (i === 0 && roleChoice === "general_suspect") {
                seatKinds.push("general_suspect");
            } else {
                seatKinds.push("side_crime");
            }
        }
    }

    // تحديد كرسي اللاعب الحقيقي
    let humanSeatIndex = -1;
    if (roleChoice === "random") {
        humanSeatIndex = Math.floor(Math.random() * seatKinds.length);
    } else {
        humanSeatIndex = seatKinds.indexOf(roleChoice);
        if (humanSeatIndex === -1) {
            humanSeatIndex = 0;
        }
    }

    const humanKind = seatKinds[humanSeatIndex];
    const botKinds = seatKinds.filter((_, idx) => idx !== humanSeatIndex);
    shuffleInPlace(botKinds);

    const assignments = {};
    const humanPlayerId = "human_1";
    const humanCard = buildCardForSlot(activeCase, humanKind, unusedSuspects);

    assignments[humanPlayerId] = {
        playerId: humanPlayerId,
        playerName: t("solo.you_label"),
        isBot: false,
        ...humanCard
    };

    botKinds.forEach((kind, idx) => {
        const botId = `bot_${idx + 1}`;
        const botCard = buildCardForSlot(activeCase, kind, unusedSuspects);
        assignments[botId] = {
            playerId: botId,
            playerName: t("solo.bot_name", { num: idx + 1 }),
            isBot: true,
            ...botCard
        };
    });

    const guiltyEntry = Object.values(assignments).find((a) => a.is_guilty === true);
    let defenseClientUID = guiltyEntry ? guiltyEntry.playerId : null;
    if (!defenseClientUID) {
        const suspectEntry = Object.values(assignments).find((a) => isSuspectRole(a));
        defenseClientUID = suspectEntry ? suspectEntry.playerId : null;
    }

    return {
        humanPlayerId,
        assignments,
        defenseClientUID
    };
}

// ==========================================================================
// حالة الواجهة والتشغيل الفعلي داخل solo.html
// ==========================================================================
let allCases = [];
let selectedCase = null;
let totalPlayers = 6;
let selectedDifficulty = "medium";
let sessionState = null;
let activePromptContext = null;

function getCaseMinPlayers(caseObj) {
    return Math.max(SOLO_MIN_PLAYERS, Number(caseObj?.required_players) || SOLO_MIN_PLAYERS);
}

function getCaseMaxPlayers(caseObj) {
    const suspectsLen = Array.isArray(caseObj?.suspects_pool) ? caseObj.suspects_pool.length : 6;
    return Math.min(SOLO_MAX_PLAYERS, 4 + suspectsLen);
}

function showSoloAlert(message) {
    const modal = document.getElementById("modal-solo-alert");
    const msgEl = document.getElementById("solo-alert-message");
    if (!modal || !msgEl) return;
    msgEl.textContent = message;
    modal.style.display = "flex";
}

function renderCaseOptions() {
    const select = document.getElementById("solo-case-select");
    if (!select) return;

    const currentValue = select.value;
    select.innerHTML = "";

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = t("solo.case_placeholder");
    select.appendChild(placeholder);

    allCases.forEach((c) => {
        const opt = document.createElement("option");
        opt.value = String(c.id);
        opt.textContent = `${c.id}. ${translateCaseTitle(c.id, c.title)}`;
        select.appendChild(opt);
    });

    if (currentValue) {
        select.value = currentValue;
    } else if (allCases.length > 0) {
        select.value = String(allCases[0].id);
        selectedCase = allCases[0];
    }
    syncPlayerCountBounds();
}

function syncPlayerCountBounds() {
    const min = getCaseMinPlayers(selectedCase);
    const max = getCaseMaxPlayers(selectedCase);
    if (totalPlayers < min) totalPlayers = min;
    if (totalPlayers > max) totalPlayers = max;

    const minHintEl = document.getElementById("solo-case-min-hint");
    if (minHintEl) {
        minHintEl.textContent = selectedCase ? t("solo.case_min_players", { min }) : "";
    }

    const displayEl = document.getElementById("solo-players-display");
    const breakdownEl = document.getElementById("solo-players-breakdown");
    const minusBtn = document.getElementById("btn-solo-players-minus");
    const plusBtn = document.getElementById("btn-solo-players-plus");

    if (displayEl) displayEl.textContent = String(totalPlayers);
    if (breakdownEl) {
        breakdownEl.textContent = t("solo.players_breakdown", {
            total: totalPlayers,
            bots: totalPlayers - 1
        });
    }
    if (minusBtn) minusBtn.disabled = totalPlayers <= min;
    if (plusBtn) plusBtn.disabled = totalPlayers >= max;
}

function updateSuspicionMeterUI() {
    const meter = document.getElementById("solo-suspicion-meter");
    if (!meter) return;

    if (!sessionState || !sessionState.assignments) {
        meter.style.display = "none";
        return;
    }

    const humanCard = sessionState.assignments[sessionState.humanPlayerId];
    if (!isSuspectRole(humanCard)) {
        meter.style.display = "none";
        return;
    }

    const score = Math.max(0, Math.min(100, Number(sessionState.suspicionScore ?? INITIAL_SUSPICION_SCORE)));
    const scoreTextEl = document.getElementById("solo-meter-score-text");
    const fillEl = document.getElementById("solo-meter-fill");
    const thumbEl = document.getElementById("solo-meter-thumb");

    if (scoreTextEl) {
        scoreTextEl.textContent = t("solo.suspicion_value", { score });
    }
    if (fillEl) {
        fillEl.style.width = `${score}%`;
    }
    if (thumbEl) {
        thumbEl.style.insetInlineStart = `calc(${score}% - 10px)`;
    }

    meter.style.display = "flex";
}

function renderActiveStage() {
    if (!sessionState) return;
    const setupSection = document.getElementById("solo-setup-section");
    const resumeBox = document.getElementById("solo-resume-box");
    const stageSection = document.getElementById("solo-stage-section");

    if (setupSection) setupSection.style.display = "none";
    if (resumeBox) resumeBox.style.display = "none";
    if (stageSection) stageSection.style.display = "flex";

    const activeCase = allCases.find((c) => String(c.id) === String(sessionState.caseId));
    const humanCard = sessionState.assignments[sessionState.humanPlayerId];

    const metaEl = document.getElementById("solo-session-meta");
    if (metaEl) {
        const caseTitle = activeCase ? translateCaseTitle(activeCase.id, activeCase.title) : String(sessionState.caseId);
        const diffLabel = t(`solo.difficulty_${sessionState.difficulty}`);
        const countLabel = t("solo.players_breakdown", {
            total: sessionState.totalPlayers,
            bots: sessionState.totalPlayers - 1
        });
        metaEl.innerHTML = `
            <span class="solo-meta-tag">${escapeHtml(caseTitle)}</span>
            <span class="solo-meta-tag">${escapeHtml(diffLabel)}</span>
            <span class="solo-meta-tag">${escapeHtml(countLabel)}</span>
        `;
    }

    if (humanCard) {
        const roleNameEl = document.getElementById("solo-human-role-name");
        const publicStoryEl = document.getElementById("solo-human-public-story");
        const secretEl = document.getElementById("solo-human-secret-interest");
        const goalEl = document.getElementById("solo-human-acting-goal");

        if (roleNameEl) roleNameEl.textContent = translateRoleTitle(humanCard.role_name);
        if (publicStoryEl) publicStoryEl.textContent = humanCard.public_story || "-";
        if (secretEl) secretEl.textContent = humanCard.secret_interest || "-";
        if (goalEl) goalEl.textContent = humanCard.character_context?.acting_goal || "-";
    }

    const grid = document.getElementById("solo-participants-grid");
    if (grid) {
        grid.innerHTML = "";
        Object.values(sessionState.assignments).forEach((participant) => {
            const seat = document.createElement("div");
            seat.className = "solo-seat-card" + (participant.isBot ? "" : " is-human");

            const displayName = participant.isBot
                ? t("solo.bot_name", { num: participant.playerId.replace("bot_", "") })
                : t("solo.you_label");
            const badgeText = participant.isBot ? t("solo.bot_badge") : t("solo.you_badge");
            const roleText = participant.isBot
                ? participant.role_type === "judge" || participant.role_type === "lawyer"
                    ? translateRoleTitle(participant.role_name)
                    : t("role.suspect")
                : translateRoleTitle(participant.role_name);

            seat.innerHTML = `
                <div class="solo-seat-top">
                    <span>${escapeHtml(displayName)}</span>
                    <span class="solo-seat-badge">${escapeHtml(badgeText)}</span>
                </div>
                <div class="solo-seat-role">${escapeHtml(roleText)}</div>
            `;
            grid.appendChild(seat);
        });
    }

    const lastBox = document.getElementById("solo-last-action-box");
    if (lastBox) {
        if (sessionState.lastOutcomeMessageKey) {
            lastBox.textContent = t(sessionState.lastOutcomeMessageKey);
        } else {
            lastBox.textContent = t("solo.no_actions_yet");
        }
    }

    updateSuspicionMeterUI();
}

function buildQuestionPromptForHuman(activeCase, humanCard, assignments, defenseClientUID) {
    const clientName = defenseClientUID && assignments[defenseClientUID] ? assignments[defenseClientUID].role_name : "";
    let pool = [];

    if (humanCard.role_type === "lawyer" && String(humanCard.role_name || "").includes("دفاع")) {
        pool = getQuestionsForTarget(activeCase, humanCard, "defense_lawyer", clientName);
    } else if (isSuspectRole(humanCard)) {
        pool = getQuestionsForTarget(activeCase, humanCard, "judge", clientName);
    }

    let questionItem = null;
    if (pool.length > 0) {
        questionItem = pool[Math.floor(Math.random() * pool.length)];
    } else {
        const fallbackKey =
            humanCard.role_type === "judge"
                ? "solo.default_prompt_judge"
                : humanCard.role_type === "lawyer"
                  ? "solo.default_prompt_prosecutor"
                  : "solo.default_prompt_generic";
        questionItem = { text: t(fallbackKey) };
    }

    const guidance = resolvePerformanceHelp({
        type: "question",
        item: questionItem,
        roleCard: humanCard,
        allowFallback: true
    });

    const parsedKeys = (guidance.keys || []).map((rawKey) => parseImprovKey(rawKey, humanCard.role_name));

    return {
        questionText: questionItem.text,
        parsedKeys
    };
}

function openHumanAnswerModal() {
    if (!sessionState) return;
    const activeCase = allCases.find((c) => String(c.id) === String(sessionState.caseId));
    const humanCard = sessionState.assignments[sessionState.humanPlayerId];
    if (!activeCase || !humanCard) return;

    activePromptContext = buildQuestionPromptForHuman(
        activeCase,
        humanCard,
        sessionState.assignments,
        sessionState.defenseClientUID
    );

    const questionEl = document.getElementById("solo-answer-question");
    const keysContainer = document.getElementById("solo-answer-keys");
    const inputEl = document.getElementById("solo-answer-input");
    const errorEl = document.getElementById("solo-answer-error");

    if (questionEl) questionEl.textContent = activePromptContext.questionText;
    if (keysContainer) {
        keysContainer.innerHTML = "";
        activePromptContext.parsedKeys.forEach((keyObj) => {
            const chip = document.createElement("div");
            chip.className = "improv-key-chip";
            chip.textContent = keyObj.text;
            keysContainer.appendChild(chip);
        });
    }
    if (inputEl) inputEl.value = "";
    if (errorEl) {
        errorEl.style.display = "none";
        errorEl.textContent = "";
    }

    const modal = document.getElementById("modal-solo-answer");
    if (modal) modal.style.display = "flex";
}

function handleHumanAnswerSubmit() {
    if (!sessionState || !activePromptContext) return;
    const inputEl = document.getElementById("solo-answer-input");
    const errorEl = document.getElementById("solo-answer-error");
    const answerText = inputEl ? inputEl.value.trim() : "";

    const check = validateAnswerHasImprovKey(answerText, activePromptContext.parsedKeys);
    if (!check.valid) {
        if (errorEl) {
            errorEl.textContent = t("solo.validation_missing_key");
            errorEl.style.display = "block";
        }
        return;
    }

    if (errorEl) errorEl.style.display = "none";

    const result = calculateSuspicionScore(sessionState.suspicionScore, check.matchedKeys, sessionState.difficulty);
    sessionState.suspicionScore = result.suspicionScore;

    let outcomeKey = "solo.answer_accepted_neutral";
    if (result.outcome === "evaded") outcomeKey = "solo.answer_accepted_evaded";
    else if (result.outcome === "exposed") outcomeKey = "solo.answer_accepted_exposed";

    sessionState.lastOutcomeMessageKey = outcomeKey;
    sessionState.history = Array.isArray(sessionState.history) ? sessionState.history : [];
    sessionState.history.push({
        by: sessionState.humanPlayerId,
        question: activePromptContext.questionText,
        answer: answerText,
        matchedKeys: check.matchedKeys,
        delta: result.delta,
        suspicionScore: result.suspicionScore
    });

    saveOfflineSession(sessionState, SOLO_SESSION_STORAGE_KEY);

    const modal = document.getElementById("modal-solo-answer");
    if (modal) modal.style.display = "none";

    renderActiveStage();
}

function checkResumeSession() {
    const saved = loadOfflineSession(SOLO_SESSION_STORAGE_KEY);
    const resumeBox = document.getElementById("solo-resume-box");
    const metaEl = document.getElementById("solo-resume-meta");
    if (!resumeBox || !saved || !saved.caseId || !saved.assignments) {
        if (resumeBox) resumeBox.style.display = "none";
        return;
    }

    const activeCase = allCases.find((c) => String(c.id) === String(saved.caseId));
    if (metaEl) {
        const caseTitle = activeCase ? translateCaseTitle(activeCase.id, activeCase.title) : String(saved.caseId);
        const diffLabel = t(`solo.difficulty_${saved.difficulty || "medium"}`);
        metaEl.innerHTML = `
            <span class="solo-meta-tag">${escapeHtml(caseTitle)}</span>
            <span class="solo-meta-tag">${escapeHtml(diffLabel)}</span>
        `;
    }
    resumeBox.style.display = "flex";
}

function bindEvents() {
    const caseSelect = document.getElementById("solo-case-select");
    if (caseSelect) {
        caseSelect.addEventListener("change", () => {
            selectedCase = allCases.find((c) => String(c.id) === String(caseSelect.value)) || null;
            syncPlayerCountBounds();
        });
    }

    const minusBtn = document.getElementById("btn-solo-players-minus");
    if (minusBtn) {
        minusBtn.addEventListener("click", () => {
            const min = getCaseMinPlayers(selectedCase);
            if (totalPlayers > min) {
                totalPlayers--;
                syncPlayerCountBounds();
            }
        });
    }

    const plusBtn = document.getElementById("btn-solo-players-plus");
    if (plusBtn) {
        plusBtn.addEventListener("click", () => {
            const max = getCaseMaxPlayers(selectedCase);
            if (totalPlayers < max) {
                totalPlayers++;
                syncPlayerCountBounds();
            }
        });
    }

    const diffButtons = document.querySelectorAll("#solo-difficulty-group .solo-seg-btn");
    diffButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
            diffButtons.forEach((b) => b.classList.remove("is-active"));
            btn.classList.add("is-active");
            selectedDifficulty = btn.dataset.difficulty || "medium";
        });
    });

    const startBtn = document.getElementById("btn-solo-start");
    if (startBtn) {
        startBtn.addEventListener("click", () => {
            if (!selectedCase) {
                showSoloAlert(t("solo.alert_select_case"));
                return;
            }
            const min = getCaseMinPlayers(selectedCase);
            if (totalPlayers < min) {
                showSoloAlert(t("solo.alert_min_players", { min }));
                return;
            }

            const roleSelect = document.getElementById("solo-role-select");
            const chosenRole = roleSelect ? roleSelect.value : "random";
            const distributed = distributeSoloRoles(selectedCase, totalPlayers, chosenRole);

            sessionState = {
                mode: "solo",
                caseId: selectedCase.id,
                totalPlayers,
                difficulty: selectedDifficulty,
                requestedRole: chosenRole,
                humanPlayerId: distributed.humanPlayerId,
                assignments: distributed.assignments,
                defenseClientUID: distributed.defenseClientUID,
                suspicionScore: INITIAL_SUSPICION_SCORE,
                lastOutcomeMessageKey: null,
                history: []
            };

            saveOfflineSession(sessionState, SOLO_SESSION_STORAGE_KEY);
            renderActiveStage();
        });
    }

    const resumeBtn = document.getElementById("btn-solo-resume");
    if (resumeBtn) {
        resumeBtn.addEventListener("click", () => {
            const saved = loadOfflineSession(SOLO_SESSION_STORAGE_KEY);
            if (!saved) return;
            sessionState = saved;
            renderActiveStage();
        });
    }

    const discardBtn = document.getElementById("btn-solo-discard-resume");
    if (discardBtn) {
        discardBtn.addEventListener("click", () => {
            clearOfflineSession(SOLO_SESSION_STORAGE_KEY);
            sessionState = null;
            checkResumeSession();
        });
    }

    const newRoundBtn = document.getElementById("btn-solo-new-round");
    if (newRoundBtn) {
        newRoundBtn.addEventListener("click", () => {
            clearOfflineSession(SOLO_SESSION_STORAGE_KEY);
            sessionState = null;
            document.getElementById("solo-stage-section").style.display = "none";
            document.getElementById("solo-setup-section").style.display = "flex";
            updateSuspicionMeterUI();
            checkResumeSession();
        });
    }

    const openAnswerBtn = document.getElementById("btn-solo-open-answer");
    if (openAnswerBtn) {
        openAnswerBtn.addEventListener("click", openHumanAnswerModal);
    }

    const botStubBtn = document.getElementById("btn-solo-bot-stub");
    if (botStubBtn) {
        botStubBtn.addEventListener("click", () => {
            const firstBot = sessionState
                ? Object.values(sessionState.assignments).find((p) => p.isBot)
                : null;
            generateBotReply(firstBot, activePromptContext, sessionState);
            const lastBox = document.getElementById("solo-last-action-box");
            if (lastBox) lastBox.textContent = t("solo.bot_stub_notice");
        });
    }

    const submitAnswerBtn = document.getElementById("btn-solo-submit-answer");
    if (submitAnswerBtn) {
        submitAnswerBtn.addEventListener("click", handleHumanAnswerSubmit);
    }

    const closeAnswerBtn = document.getElementById("btn-solo-close-answer");
    if (closeAnswerBtn) {
        closeAnswerBtn.addEventListener("click", () => {
            document.getElementById("modal-solo-answer").style.display = "none";
        });
    }

    const alertOkBtn = document.getElementById("btn-solo-alert-ok");
    if (alertOkBtn) {
        alertOkBtn.addEventListener("click", () => {
            document.getElementById("modal-solo-alert").style.display = "none";
        });
    }

    window.addEventListener("court_language_changed", () => {
        applyTranslations(document);
        renderCaseOptions();
        checkResumeSession();
        if (sessionState) {
            renderActiveStage();
        }
    });
}

async function initSoloPage() {
    if (typeof document === "undefined") return;
    applyTranslations(document);

    try {
        allCases = await loadCases();
    } catch (err) {
        console.error("[Solo] Failed to load cases:", err);
        allCases = [];
    }

    renderCaseOptions();
    checkResumeSession();
    bindEvents();
}

if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initSoloPage);
    } else {
        initSoloPage();
    }
}
