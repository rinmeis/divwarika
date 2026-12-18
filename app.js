/* ══════════════════════════
   FIREBASE INIT
══════════════════════════ */
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
import {
  getAuth,
  signInAnonymously,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  query,
  runTransaction,
  writeBatch,
  increment,
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBU0mVjPegSFXdhj79H4K0H9fzDz-Qwebs",
  authDomain: "divwarika.firebaseapp.com",
  projectId: "divwarika",
  storageBucket: "divwarika.firebasestorage.app",
  messagingSenderId: "411543659073",
  appId: "1:411543659073:web:5baae3bf1f935e54c29cc0",
};
const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);

/* ══════════════════════════
   定数・共有状態
══════════════════════════ */
const VERSION = "ver.1.6.3";
const MP_BASE_URL = "https://rinmeis.github.io/money_pocket/";

let myUid = null; // 匿名認証uid
let groupId = null; // URLの ?g= パラメータ
let groupData = null; // groups/{groupId} の最新ドキュメント
let members = []; // members 配列（joinedAt昇順）
let expenses = []; // expenses 配列（createdAt昇順）
let receivedChecks = []; // groups/{gid}/receivedChecks の現在のドキュメント一覧
let myMember = null; // 自分のuidに対応するmember(無ければnull)

let unsubGroup = null;
let unsubMembers = null;
let unsubExpenses = null;
let unsubReceivedChecks = null;

let editingExpenseId = null; // 編集中の立替id（nullなら新規）
let splitType = "equal"; // 立替モーダル内の分け方トグル状態
let amountItems = []; // 金額欄の内訳（足し算する項目の配列）。空なら金額欄に直接入力するモード

/* ══════════════════════════
   汎用ヘルパー
══════════════════════════ */
function escHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function yen(n) {
  const r = Math.round(Number(n) || 0);
  return r.toLocaleString("ja-JP");
}
function lockScroll() {
  document.body.style.overflow = "hidden";
}
function unlockScroll() {
  document.body.style.overflow = "";
}

function showScreen(name) {
  ["loading", "home", "group", "notfound"].forEach((s) => {
    document
      .getElementById("screen-" + s)
      .classList.toggle("active", s === name);
  });
}

/* localStorage: 参加/作成したグループ履歴 */
function loadGroupHistory() {
  try {
    return JSON.parse(localStorage.getItem("wk_groups") || "[]");
  } catch (e) {
    return [];
  }
}
function saveGroupHistory(list) {
  try {
    localStorage.setItem("wk_groups", JSON.stringify(list));
  } catch (e) {}
}
function addGroupToHistory(gid, name) {
  const list = loadGroupHistory().filter((g) => g.groupId !== gid);
  list.unshift({ groupId: gid, name });
  saveGroupHistory(list.slice(0, 50));
}

/* ══════════════════════════
   起動シーケンス
   1) signInAnonymously → onAuthStateChanged で uid 取得
   2) URLの ?g= を見てホーム/グループ画面を分岐
══════════════════════════ */
showScreen("loading");
signInAnonymously(auth).catch((err) => {
  console.error("匿名認証に失敗しました", err);
});
onAuthStateChanged(auth, (user) => {
  if (!user) return; // 未確定の間は何もしない（ローディング継続）
  myUid = user.uid;
  initRouting();
});

function initRouting() {
  const params = new URLSearchParams(location.search);
  const g = params.get("g");
  if (g) {
    groupId = g;
    enterGroupScreen(groupId);
  } else {
    enterHomeScreen();
  }
}

/* ══════════════════════════
   ホーム画面
══════════════════════════ */
function enterHomeScreen() {
  renderGroupHistory();
  showScreen("home");
}

// 履歴1件分のHTML。withDel=true のとき「リストから消去」×ボタンを付ける
function groupHistoryItemHtml(g, withDel) {
  return `
    <div class="group-history-item">
      <div class="group-history-main" onclick="goToGroup('${escHtml(g.groupId)}')">
        <span class="group-history-name">${escHtml(g.name)}</span>
        <i class="ti ti-chevron-right" aria-hidden="true"></i>
      </div>
      ${withDel ? `<button class="group-history-del" onclick="removeGroupFromHistory('${escHtml(g.groupId)}')" aria-label="リストから削除"><i class="ti ti-x" aria-hidden="true"></i></button>` : ""}
    </div>`;
}

// 参加中（未ロック）と終了（ロック済み）に分けて表示。
// 終了判定は各グループのFirestore上の locked を見る。終了グループのみ×で消去可。
async function renderGroupHistory() {
  const list = loadGroupHistory();
  const activeEl = document.getElementById("group-history-active");
  const finishedEl = document.getElementById("group-history-finished");
  if (!list.length) {
    activeEl.innerHTML = `<div class="history-empty">まだ参加したグループはありません</div>`;
    finishedEl.innerHTML = `<div class="history-empty">終了したグループはありません</div>`;
    return;
  }
  activeEl.innerHTML = `<div class="history-empty">読み込み中…</div>`;
  finishedEl.innerHTML = "";

  // 各グループの locked 状態を取得（取得不可・不在は終了扱いにして消去可能にする）
  const results = await Promise.all(
    list.map(async (g) => {
      try {
        const snap = await getDoc(doc(db, "groups", g.groupId));
        if (!snap.exists()) return { ...g, finished: true };
        return { ...g, finished: !!snap.data().locked };
      } catch (e) {
        return { ...g, finished: true };
      }
    }),
  );

  const active = results.filter((r) => !r.finished);
  const finished = results.filter((r) => r.finished);

  activeEl.innerHTML = active.length
    ? active.map((g) => groupHistoryItemHtml(g, false)).join("")
    : `<div class="history-empty">参加中のグループはありません</div>`;
  finishedEl.innerHTML = finished.length
    ? finished.map((g) => groupHistoryItemHtml(g, true)).join("")
    : `<div class="history-empty">終了したグループはありません</div>`;
}
window.goToGroup = function (gid) {
  location.href = location.pathname + "?g=" + encodeURIComponent(gid);
};
// グループ画面から一覧（ホーム）へ戻る
window.goHome = function () {
  location.href = location.pathname;
};
// 履歴リストからグループを消す（localStorageのみ。Firestoreのグループ自体は削除しない）
window.removeGroupFromHistory = function (gid) {
  if (
    !confirm(
      "このグループを一覧から消去しますか？\n（グループ自体は削除されず、URLから再度開けます）",
    )
  )
    return;
  saveGroupHistory(loadGroupHistory().filter((g) => g.groupId !== gid));
  renderGroupHistory();
};

/* ── グループ作成モーダル ── */
window.openCreateGroupModal = function () {
  document.getElementById("new-group-name").value = "";
  document.getElementById("new-group-myname").value = "";
  lockScroll();
  document.getElementById("create-group-modal").classList.add("open");
};
window.closeCreateGroupModal = function () {
  document.getElementById("create-group-modal").classList.remove("open");
  unlockScroll();
};

window.submitCreateGroup = async function () {
  const name = document.getElementById("new-group-name").value.trim();
  const myName = document.getElementById("new-group-myname").value.trim();
  if (!name) {
    alert("グループ名を入力してください");
    return;
  }
  if (name.length > 50) {
    alert("グループ名は50文字以内で入力してください");
    return;
  }
  if (!myName) {
    alert("あなたの名前を入力してください");
    return;
  }
  if (myName.length > 20) {
    alert("名前は20文字以内で入力してください");
    return;
  }

  try {
    // group作成: ルール上 name/locked:false/creatorUid==uid が必須
    const groupRef = await addDoc(collection(db, "groups"), {
      name,
      locked: false,
      creatorUid: myUid,
      createdAt: serverTimestamp(),
    });
    // 作成者自身もmemberとして登録
    await addDoc(collection(db, "groups", groupRef.id, "members"), {
      name: myName,
      uid: myUid,
      joinedAt: serverTimestamp(),
    });
    addGroupToHistory(groupRef.id, name);
    closeCreateGroupModal();
    location.href = location.pathname + "?g=" + encodeURIComponent(groupRef.id);
  } catch (err) {
    console.error(err);
    alert(
      "グループの作成に失敗しました。通信状況をご確認のうえ再度お試しください。",
    );
  }
};

/* ══════════════════════════
   グループ画面
══════════════════════════ */
async function enterGroupScreen(gid) {
  showScreen("loading");
  try {
    const groupRef = doc(db, "groups", gid);
    const snap = await getDoc(groupRef);
    if (!snap.exists()) {
      showScreen("notfound");
      return;
    }
    groupData = { id: gid, ...snap.data() };
    subscribeGroupRealtime(gid);
  } catch (err) {
    console.error(err);
    showScreen("notfound");
  }
}

function subscribeGroupRealtime(gid) {
  // group本体(locked等)
  unsubGroup = onSnapshot(
    doc(db, "groups", gid),
    (snap) => {
      if (!snap.exists()) {
        showScreen("notfound");
        return;
      }
      groupData = { id: gid, ...snap.data() };
      renderGroupScreen();
    },
    (err) => console.error("group onSnapshot error", err),
  );

  // members（joinedAt昇順で並べたいのでクライアント側でソート）
  unsubMembers = onSnapshot(
    query(collection(db, "groups", gid, "members")),
    (snap) => {
      members = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => tsMillis(a.joinedAt) - tsMillis(b.joinedAt));
      myMember = members.find((m) => m.uid === myUid) || null;
      checkJoinedOrPrompt(gid);
      renderGroupScreen();
    },
    (err) => console.error("members onSnapshot error", err),
  );

  // expenses（createdAt昇順）
  unsubExpenses = onSnapshot(
    query(collection(db, "groups", gid, "expenses")),
    (snap) => {
      expenses = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => tsMillis(a.createdAt) - tsMillis(b.createdAt));
      renderGroupScreen();
    },
    (err) => console.error("expenses onSnapshot error", err),
  );

  // receivedChecks（送金の受け取りチェック。ドキュメントIDは "受取人uid__送金元memberId"）
  unsubReceivedChecks = onSnapshot(
    query(collection(db, "groups", gid, "receivedChecks")),
    (snap) => {
      receivedChecks = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderGroupScreen();
    },
    (err) => console.error("receivedChecks onSnapshot error", err),
  );

  showScreen("group");
}

function tsMillis(ts) {
  // serverTimestampが未反映(pending)の場合はnullになるので、その場合は現在時刻扱い（並び順の暫定対応）
  if (!ts) return Date.now();
  if (typeof ts.toMillis === "function") return ts.toMillis();
  return Date.now();
}

let joinPromptShown = false;
function checkJoinedOrPrompt(gid) {
  if (myMember) {
    joinPromptShown = false;
    document.getElementById("join-group-modal").classList.remove("open");
    return;
  }
  if (joinPromptShown) return; // 一度開いたら入力中に再描画で閉じないようにする
  joinPromptShown = true;
  openJoinGroupModal();
}

function unsubscribeAll() {
  if (unsubGroup) {
    unsubGroup();
    unsubGroup = null;
  }
  if (unsubMembers) {
    unsubMembers();
    unsubMembers = null;
  }
  if (unsubExpenses) {
    unsubExpenses();
    unsubExpenses = null;
  }
  if (unsubReceivedChecks) {
    unsubReceivedChecks();
    unsubReceivedChecks = null;
  }
}
window.addEventListener("beforeunload", unsubscribeAll);
window.addEventListener("pagehide", unsubscribeAll);

/* ── 参加モーダル ── */
function openJoinGroupModal() {
  document.getElementById("join-group-desc").textContent =
    (groupData ? groupData.name : "") +
    " に参加します。表示用の名前を入力してください。";
  document.getElementById("join-myname").value = "";
  lockScroll();
  document.getElementById("join-group-modal").classList.add("open");
}
window.submitJoinGroup = async function () {
  const name = document.getElementById("join-myname").value.trim();
  if (!name) {
    alert("名前を入力してください");
    return;
  }
  if (name.length > 20) {
    alert("名前は20文字以内で入力してください");
    return;
  }
  if (members.some((m) => m.name === name)) {
    alert("同じ名前の参加者がすでにいます。別の名前を入力してください");
    return;
  }
  try {
    await addDoc(collection(db, "groups", groupId, "members"), {
      name,
      uid: myUid,
      joinedAt: serverTimestamp(),
    });
    addGroupToHistory(groupId, groupData ? groupData.name : name);
    document.getElementById("join-group-modal").classList.remove("open");
    unlockScroll();
  } catch (err) {
    console.error(err);
    alert("参加に失敗しました。通信状況をご確認のうえ再度お試しください。");
  }
};

/* ── 名前変更モーダル（自分自身のみ変更可） ── */
window.openRenameModal = function () {
  if (!myMember) return;
  document.getElementById("rename-input").value = myMember.name;
  lockScroll();
  document.getElementById("rename-modal").classList.add("open");
};
window.closeRenameModal = function () {
  document.getElementById("rename-modal").classList.remove("open");
  unlockScroll();
};
window.submitRename = async function () {
  if (!myMember) return;
  const name = document.getElementById("rename-input").value.trim();
  if (!name) {
    alert("名前を入力してください");
    return;
  }
  if (name.length > 20) {
    alert("名前は20文字以内で入力してください");
    return;
  }
  if (name !== myMember.name && members.some((m) => m.name === name)) {
    alert("同じ名前の参加者がすでにいます。別の名前を入力してください");
    return;
  }
  try {
    await updateDoc(doc(db, "groups", groupId, "members", myMember.id), {
      name,
    });
    closeRenameModal();
  } catch (err) {
    console.error(err);
    alert(
      "名前の変更に失敗しました。通信状況をご確認のうえ再度お試しください。",
    );
  }
};

/* ── 共有URLコピー ── */
window.copyShareUrl = async function () {
  const url =
    location.origin + location.pathname + "?g=" + encodeURIComponent(groupId);
  try {
    await navigator.clipboard.writeText(url);
    alert("URLをコピーしました");
  } catch (err) {
    // clipboard API不可の環境向けフォールバック
    prompt("以下のURLをコピーしてください", url);
  }
};

/* ══════════════════════════
   グループ画面の描画
══════════════════════════ */
function renderGroupScreen() {
  if (!groupData) return;
  document.getElementById("group-name-label").textContent = groupData.name;
  document.getElementById("lock-badge").style.display = groupData.locked
    ? "flex"
    : "none";

  // メンバータグ（自分のタグにだけ名前変更ボタンを付ける）
  document.getElementById("member-tags").innerHTML = members
    .map((m) => {
      const isMe = m.uid === myUid;
      const editBtn = isMe
        ? `<button class="rename-btn" onclick="openRenameModal()" aria-label="名前を変更"><i class="ti ti-pencil" aria-hidden="true"></i></button>`
        : "";
      return `<span class="member-tag${isMe ? " me" : ""}">${escHtml(m.name)}${isMe ? "（あなた）" : ""}${editBtn}</span>`;
    })
    .join("");

  // 立替を追加ボタンはロック中は隠す。ロックボタンはロック中/解除中で切替表示
  document.getElementById("btn-add-expense").style.display = groupData.locked
    ? "none"
    : "flex";
  document.getElementById("btn-lock").style.display = groupData.locked
    ? "none"
    : "flex";
  const btnUnlock = document.getElementById("btn-unlock");
  btnUnlock.style.display = groupData.locked ? "flex" : "none";
  const unlockBlocked = hasAnyReceivedCheck();
  btnUnlock.disabled = unlockBlocked;
  btnUnlock.title = unlockBlocked
    ? "受け取り済みの送金があるため、ロックを解除できません"
    : "";

  renderExpenseList();
  renderSettlement();
  renderSubtotals();
}

function memberName(memberId) {
  const m = members.find((x) => x.id === memberId);
  return m ? m.name : "（退出済み）";
}

// 対象者の名前を「A・B・C」の形にまとめる
function targetNamesText(exp) {
  const ids = Array.isArray(exp.targets) ? exp.targets : [];
  return ids.map((id) => memberName(id)).join("・");
}

function renderExpenseList() {
  const el = document.getElementById("expense-list");
  if (!expenses.length) {
    el.innerHTML = `<div class="expense-empty">まだ立替の記録がありません</div>`;
    return;
  }
  el.innerHTML = expenses
    .map((e) => {
      const payerName = memberName(e.payerMemberId);
      const targetCount = Array.isArray(e.targets) ? e.targets.length : 0;
      const splitLabel =
        e.splitType === "ratio" ? "比率" : `均等${targetCount}人`;
      // ロックされていなければ、グループの誰でも編集できる（本人チェックは外している）
      const editable = !groupData.locked;
      return `<div class="expense-card${editable ? " editable" : ""}" ${editable ? `onclick="openExpenseModal('${e.id}')"` : ""}>
      <div class="expense-card-top">
        <span class="expense-card-desc">${escHtml(e.description || "")}</span>
        <span class="expense-card-amt">¥${yen(e.amount)}</span>
      </div>
      <div class="expense-card-sub">${escHtml(payerName)}が立替・${splitLabel}</div>
      <div class="expense-card-targets">対象：${escHtml(targetNamesText(e))}</div>
    </div>`;
    })
    .join("");
}

/* ══════════════════════════
   立替 追加/編集モーダル
══════════════════════════ */
window.openExpenseModal = function (expenseId) {
  editingExpenseId = expenseId || null;
  const editing = !!expenseId;
  const exp = editing ? expenses.find((e) => e.id === expenseId) : null;

  document.getElementById("expense-modal-title").textContent = editing
    ? "立替を編集"
    : "立替を追加";

  // 立替者select（デフォルトは自分のmember）
  const payerSel = document.getElementById("exp-payer");
  payerSel.innerHTML = members
    .map((m) => `<option value="${m.id}">${escHtml(m.name)}</option>`)
    .join("");
  payerSel.value = exp
    ? exp.payerMemberId
    : myMember
      ? myMember.id
      : members[0]
        ? members[0].id
        : "";

  document.getElementById("exp-amount").value = exp ? exp.amount : "";
  amountItems =
    exp && Array.isArray(exp.amountItems) ? exp.amountItems.slice() : [];
  renderAmountItems();
  document.getElementById("exp-desc").value = exp ? exp.description || "" : "";

  splitType = exp ? (exp.splitType === "ratio" ? "ratio" : "equal") : "equal";
  document
    .getElementById("exp-split-toggle")
    .classList.toggle("on", splitType === "ratio");
  document.getElementById("exp-ratio-row").style.display =
    splitType === "ratio" ? "block" : "none";

  const checkedTargets =
    exp && Array.isArray(exp.targets) ? exp.targets : members.map((m) => m.id);
  const ratios = exp && exp.ratios ? exp.ratios : {};
  renderExpTargets(checkedTargets, ratios);

  renderExpenseModalActions();
  lockScroll();
  document.getElementById("expense-modal").classList.add("open");
};

/* ── 金額の内訳（足し算） ── */
function sumAmountItems() {
  return amountItems.reduce((s, v) => s + (Number(v) || 0), 0);
}

function renderAmountItems() {
  const container = document.getElementById("exp-amount-items");
  const amountEl = document.getElementById("exp-amount");
  if (!amountItems.length) {
    container.innerHTML = "";
    amountEl.readOnly = false;
    return;
  }
  container.innerHTML =
    amountItems
      .map(
        (v, i) => `
    <div class="amount-item-row">
      <input class="amount-item-input" type="number" inputmode="numeric" value="${v || ""}" placeholder="0" oninput="onAmountItemInput(${i}, this.value)">
      <button type="button" class="amount-item-del" onclick="removeAmountItem(${i})" aria-label="内訳を削除"><i class="ti ti-x" aria-hidden="true"></i></button>
    </div>`,
      )
      .join("") +
    `<div class="amount-item-sum">合計 ¥${yen(sumAmountItems())}</div>`;
  amountEl.readOnly = true;
  amountEl.value = sumAmountItems();
}

window.onAmountItemInput = function (idx, value) {
  amountItems[idx] = Number(value) || 0;
  document.getElementById("exp-amount").value = sumAmountItems();
  const sumEl = document.querySelector(".amount-item-sum");
  if (sumEl) sumEl.textContent = `合計 ¥${yen(sumAmountItems())}`;
};

window.addAmountItem = function () {
  amountItems.push(0);
  renderAmountItems();
  const inputs = document.querySelectorAll(".amount-item-input");
  if (inputs.length) inputs[inputs.length - 1].focus();
};

window.removeAmountItem = function (idx) {
  amountItems.splice(idx, 1);
  renderAmountItems();
};

function renderExpTargets(checkedIds, ratios) {
  const targetsEl = document.getElementById("exp-targets");
  targetsEl.innerHTML = members
    .map((m) => {
      const checked = checkedIds.includes(m.id);
      return `<div class="target-row">
      <div class="target-row-label" onclick="toggleExpTarget('${m.id}')">
        <span class="target-checkbox${checked ? " checked" : ""}" id="target-cb-${m.id}">${checked ? '<i class="ti ti-check"></i>' : ""}</span>
        ${escHtml(m.name)}
      </div>
    </div>`;
    })
    .join("");
  renderExpRatios(ratios);
}

function getCheckedTargetIds() {
  return members
    .filter(
      (m) =>
        document.getElementById("target-cb-" + m.id) &&
        document
          .getElementById("target-cb-" + m.id)
          .classList.contains("checked"),
    )
    .map((m) => m.id);
}

window.toggleExpTarget = function (memberId) {
  const cb = document.getElementById("target-cb-" + memberId);
  if (!cb) return;
  const nowChecked = !cb.classList.contains("checked");
  cb.classList.toggle("checked", nowChecked);
  cb.innerHTML = nowChecked ? '<i class="ti ti-check"></i>' : "";
  // 比率モードなら、対象from/外れた分の比率入力欄も再描画
  if (splitType === "ratio") {
    renderExpRatios(collectCurrentRatios());
  }
};

function collectCurrentRatios() {
  const ratios = {};
  members.forEach((m) => {
    const input = document.getElementById("ratio-input-" + m.id);
    if (input) ratios[m.id] = Number(input.value) || 0;
  });
  return ratios;
}

function renderExpRatios(ratios) {
  const checked = getCheckedTargetIds();
  const el = document.getElementById("exp-ratios");
  el.innerHTML = checked
    .map((mid) => {
      const m = members.find((x) => x.id === mid);
      const val = ratios && ratios[mid] !== undefined ? ratios[mid] : 1;
      return `<div class="ratio-row">
      <span class="ratio-row-name">${escHtml(m ? m.name : "")}</span>
      <input class="ratio-input" type="number" inputmode="numeric" id="ratio-input-${mid}" value="${val}" min="0">
    </div>`;
    })
    .join("");
}

window.toggleSplitType = function () {
  splitType = splitType === "equal" ? "ratio" : "equal";
  document
    .getElementById("exp-split-toggle")
    .classList.toggle("on", splitType === "ratio");
  document.getElementById("exp-ratio-row").style.display =
    splitType === "ratio" ? "block" : "none";
  if (splitType === "ratio") renderExpRatios(collectCurrentRatios());
};

function renderExpenseModalActions() {
  const actions = document.getElementById("expense-modal-actions");
  if (editingExpenseId) {
    actions.innerHTML = `
      <button class="btn-delete" onclick="deleteExpense()">削除</button>
      <button class="btn-cancel" onclick="closeExpenseModal()">キャンセル</button>
      <button class="btn-save" onclick="saveExpense()">保存</button>`;
  } else {
    actions.innerHTML = `
      <button class="btn-cancel" onclick="closeExpenseModal()">キャンセル</button>
      <button class="btn-save" onclick="saveExpense()">保存</button>`;
  }
}

window.closeExpenseModal = function () {
  document.getElementById("expense-modal").classList.remove("open");
  unlockScroll();
  editingExpenseId = null;
  amountItems = [];
};

window.saveExpense = async function () {
  const payerMemberId = document.getElementById("exp-payer").value;
  const amountRaw = document.getElementById("exp-amount").value;
  const description = document.getElementById("exp-desc").value.trim();
  const targets = getCheckedTargetIds();

  if (!payerMemberId) {
    alert("立替者を選択してください");
    return;
  }
  const amount = amountItems.length
    ? Math.round(sumAmountItems())
    : Math.round(Number(amountRaw));
  if (!amount || amount <= 0 || isNaN(amount) || amount > 10000000) {
    alert("金額を正しく入力してください（1〜10,000,000円）");
    return;
  }
  if (!description) {
    alert("説明を入力してください");
    return;
  }
  if (description.length > 100) {
    alert("説明は100文字以内で入力してください");
    return;
  }
  if (!targets.length) {
    alert("対象者を1人以上選択してください");
    return;
  }

  const payer = members.find((m) => m.id === payerMemberId);
  if (!payer) {
    alert("立替者が見つかりません");
    return;
  }

  let ratios = {};
  if (splitType === "ratio") {
    ratios = collectCurrentRatios();
    // 対象外のmemberIdは送らない・対象者の比率が全て0以下なら不正
    const sumRatio = targets.reduce(
      (s, mid) => s + (Number(ratios[mid]) || 0),
      0,
    );
    if (sumRatio <= 0) {
      alert("比率は1以上の値を入力してください");
      return;
    }
    // targets外のキーは除去
    const filtered = {};
    targets.forEach((mid) => {
      filtered[mid] = Number(ratios[mid]) || 0;
    });
    ratios = filtered;
  }

  const payload = {
    payerMemberId,
    payerUid: payer.uid,
    amount,
    amountItems: amountItems.slice(),
    description,
    splitType,
    targets,
    ratios: splitType === "ratio" ? ratios : {},
    creatorUid: myUid,
  };

  try {
    if (editingExpenseId) {
      // ロック前ならグループの誰でも編集可（ver.1.3.0〜）。creatorUidは変更しない。
      await updateDoc(
        doc(db, "groups", groupId, "expenses", editingExpenseId),
        {
          payerMemberId: payload.payerMemberId,
          payerUid: payload.payerUid,
          amount: payload.amount,
          amountItems: payload.amountItems,
          description: payload.description,
          splitType: payload.splitType,
          targets: payload.targets,
          ratios: payload.ratios,
        },
      );
    } else {
      await addDoc(collection(db, "groups", groupId, "expenses"), {
        ...payload,
        createdAt: serverTimestamp(),
      });
    }
    closeExpenseModal();
  } catch (err) {
    console.error(err);
    alert(
      "立替の保存に失敗しました。通信状況をご確認のうえ再度お試しください。",
    );
  }
};

window.deleteExpense = async function () {
  if (!editingExpenseId) return;
  if (!confirm("この立替を削除しますか？")) return;
  try {
    await deleteDoc(doc(db, "groups", groupId, "expenses", editingExpenseId));
    closeExpenseModal();
  } catch (err) {
    console.error(err);
    alert("削除に失敗しました。通信状況をご確認のうえ再度お試しください。");
  }
};

/* ══════════════════════════
   ロック（清算確定）
══════════════════════════ */
window.confirmLockGroup = async function () {
  if (
    !confirm(
      "清算を確定してロックします。ロック後は立替の追加・編集・削除ができなくなります。よろしいですか？",
    )
  )
    return;
  try {
    await updateDoc(doc(db, "groups", groupId), { locked: true });
  } catch (err) {
    console.error(err);
    alert("ロックに失敗しました。通信状況をご確認のうえ再度お試しください。");
  }
};

window.confirmUnlockGroup = async function () {
  if (hasAnyReceivedCheck()) {
    alert(
      "受け取り済みのチェックがついている送金があるため、ロックを解除できません。",
    );
    return;
  }
  if (
    !confirm(
      "ロックを解除します。以降、立替の追加・編集・削除が再びできるようになります。よろしいですか？",
    )
  )
    return;
  try {
    const batch = writeBatch(db);
    receivedChecks.forEach((c) => {
      batch.delete(doc(db, "groups", groupId, "receivedChecks", c.id));
    });
    batch.update(doc(db, "groups", groupId), {
      locked: false,
      receivedCheckCount: 0,
    });
    await batch.commit();
  } catch (err) {
    console.error(err);
    if (err && err.code === "permission-denied") {
      alert(
        "受け取り済みのチェックがついている送金があるため、ロックを解除できません。",
      );
    } else {
      alert(
        "ロック解除に失敗しました。通信状況をご確認のうえ再度お試しください。",
      );
    }
  }
};

/* ══════════════════════════
   送金の受け取りチェック
   ドキュメントID = "受取人uid__送金元memberId"（本人確認をルール側でuidの文字列比較のみで行うため）
══════════════════════════ */
function transferCheckId(t) {
  const toMember = members.find((m) => m.id === t.to);
  return toMember ? `${toMember.uid}__${t.from}` : null;
}
function isTransferChecked(t) {
  const cid = transferCheckId(t);
  return cid ? receivedChecks.some((c) => c.id === cid) : false;
}
function hasAnyReceivedCheck() {
  return receivedChecks.length > 0;
}

window.toggleReceivedCheck = async function (fromMemberId) {
  if (!myMember || !groupData || !groupData.locked) return;
  const cid = `${myUid}__${fromMemberId}`;
  const checkRef = doc(db, "groups", groupId, "receivedChecks", cid);
  const groupRef = doc(db, "groups", groupId);
  const alreadyChecked = receivedChecks.some((c) => c.id === cid);
  try {
    await runTransaction(db, async (tx) => {
      if (alreadyChecked) {
        tx.delete(checkRef);
        tx.update(groupRef, { receivedCheckCount: increment(-1) });
      } else {
        tx.set(checkRef, {
          fromMemberId,
          toMemberId: myMember.id,
          checkedAt: serverTimestamp(),
        });
        tx.update(groupRef, { receivedCheckCount: increment(1) });
      }
    });
  } catch (err) {
    console.error(err);
    alert(
      "受け取りチェックの更新に失敗しました。通信状況をご確認のうえ再度お試しください。",
    );
  }
};

/* ══════════════════════════
   清算アルゴリズム
   1. 各立替を整数で按分（按分の端数は立替者以外・参加が遅い順に1円ずつ配分）
   2. メンバーごとのbalance = 立替合計 - 取り分合計
   3. 貪欲法で最小送金回数の送金リストを作成
══════════════════════════ */

// 1件の立替について、対象memberIdごとの整数取り分 {memberId: amount} を返す
function splitExpenseAmounts(exp) {
  const targets = Array.isArray(exp.targets) ? exp.targets.slice() : [];
  if (!targets.length) return {};

  // 比率を決定（equalなら全員1）
  const ratioOf = (mid) => {
    if (
      exp.splitType === "ratio" &&
      exp.ratios &&
      exp.ratios[mid] !== undefined
    ) {
      return Number(exp.ratios[mid]) || 0;
    }
    return 1;
  };
  const ratioSum = targets.reduce((s, mid) => s + ratioOf(mid), 0);
  if (ratioSum <= 0) return {};

  const amount = Number(exp.amount) || 0;
  const floors = {};
  let flooredTotal = 0;
  targets.forEach((mid) => {
    const ideal = (amount * ratioOf(mid)) / ratioSum;
    const f = Math.floor(ideal);
    floors[mid] = f;
    flooredTotal += f;
  });

  let remainder = amount - flooredTotal; // 1円ずつ配るべき残り

  // 配分順: 参加(joinedAt)が遅い順。立替者は対象に含まれていても常にfloorのまま(最少負担)
  const payerId = exp.payerMemberId;
  const orderedRecipients = members
    .map((m) => m.id)
    .filter((mid) => targets.includes(mid) && mid !== payerId)
    .reverse();

  let i = 0;
  while (remainder > 0 && orderedRecipients.length > 0) {
    const mid = orderedRecipients[i % orderedRecipients.length];
    floors[mid] += 1;
    remainder -= 1;
    i += 1;
    // 全員が対象外(=対象が立替者のみ)で残余が捌けない場合の無限ループ防止
    if (i > orderedRecipients.length * (amount + 1)) break;
  }
  // 対象者が立替者のみ等で配り切れない場合は、立替者にそのまま残す（amountとの整合維持）
  if (remainder > 0 && targets.includes(payerId)) {
    floors[payerId] += remainder;
    remainder = 0;
  }

  return floors;
}

// 全立替を通して、各メンバーの収支(balance)を計算
function computeBalances() {
  const balance = {};
  members.forEach((m) => {
    balance[m.id] = 0;
  });

  expenses.forEach((exp) => {
    // 立替者が払った分を加算
    if (balance[exp.payerMemberId] !== undefined) {
      balance[exp.payerMemberId] += Number(exp.amount) || 0;
    }
    // 各対象者の取り分を減算
    const shares = splitExpenseAmounts(exp);
    Object.keys(shares).forEach((mid) => {
      if (balance[mid] !== undefined) {
        balance[mid] -= shares[mid];
      }
    });
  });

  return balance; // {memberId: integer balance}, 総和は必ず0
}

// 最小送金回数の送金リストを貪欲法で作成
function computeTransfers(balance) {
  const creditors = []; // 受け取る人 [{id, amt}]
  const debtors = []; // 支払う人 [{id, amt}]
  Object.keys(balance).forEach((mid) => {
    const v = balance[mid];
    if (v > 0) creditors.push({ id: mid, amt: v });
    else if (v < 0) debtors.push({ id: mid, amt: -v });
  });

  creditors.sort((a, b) => b.amt - a.amt);
  debtors.sort((a, b) => b.amt - a.amt);

  const transfers = [];
  let ci = 0,
    di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const c = creditors[ci];
    const d = debtors[di];
    const amt = Math.min(c.amt, d.amt);
    if (amt > 0) {
      transfers.push({ from: d.id, to: c.id, amount: amt });
    }
    c.amt -= amt;
    d.amt -= amt;
    if (c.amt === 0) ci++;
    if (d.amt === 0) di++;
  }
  return transfers;
}

function renderSettlement() {
  const balance = computeBalances();

  const balEl = document.getElementById("settlement-balance-list");
  balEl.innerHTML = members
    .map((m) => {
      const v = balance[m.id] || 0;
      let cls = "zero",
        label = "±0",
        sign = "";
      if (v > 0) {
        cls = "plus";
        label = "受け取る";
        sign = "+";
      } else if (v < 0) {
        cls = "minus";
        label = "支払う";
        sign = "-";
      }
      const sendBtnHtml =
        groupData.locked && m.uid === myUid && v !== 0
          ? renderSendMpButton()
          : "";
      return `<div class="balance-card">
      <span class="balance-name">${escHtml(m.name)}${m.uid === myUid ? "（あなた）" : ""}</span>
      <div>
        <span class="balance-val ${cls}">${sign}¥${yen(Math.abs(v))}</span>
        <span class="balance-label">${label}</span>
      </div>
    </div>${sendBtnHtml}`;
    })
    .join("");

  const transferEl = document.getElementById("settlement-transfer-list");
  const transfers = computeTransfers(balance);
  if (!transfers.length) {
    transferEl.innerHTML = `<div class="transfer-empty">送金は発生しません</div>`;
  } else {
    transferEl.innerHTML =
      `<div class="transfer-list">` +
      transfers
        .map((t) => {
          // 受け取りチェックはロック後のみ表示。押せるのは受け取る側(to)本人だけ
          let checkHtml = "";
          if (groupData.locked) {
            const checked = isTransferChecked(t);
            const isRecipient = myMember && t.to === myMember.id;
            checkHtml = isRecipient
              ? `<button class="received-check${checked ? " checked" : ""}" onclick="toggleReceivedCheck('${escHtml(t.from)}')" aria-label="受け取り確認"><i class="ti ${checked ? "ti-square-rounded-check" : "ti-square-rounded"}" aria-hidden="true"></i></button>`
              : `<span class="received-check-view${checked ? " checked" : ""}"><i class="ti ${checked ? "ti-square-rounded-check" : "ti-square-rounded"}" aria-hidden="true"></i></span>`;
          }
          return `
      <div class="transfer-row">
        <span class="transfer-from">${escHtml(memberName(t.from))}</span>
        <i class="ti ti-arrow-right transfer-arrow" aria-hidden="true"></i>
        <span class="transfer-to">${escHtml(memberName(t.to))}</span>
        <span class="transfer-amt">¥${yen(t.amount)}</span>
        ${checkHtml}
      </div>`;
        })
        .join("") +
      `</div>`;
  }
}

// 全立替を通して、各メンバーの小計（相殺前の負担合計）を計算
function computeSubtotals() {
  const subtotal = {};
  members.forEach((m) => {
    subtotal[m.id] = 0;
  });
  expenses.forEach((exp) => {
    const shares = splitExpenseAmounts(exp);
    Object.keys(shares).forEach((mid) => {
      if (subtotal[mid] !== undefined) subtotal[mid] += shares[mid];
    });
  });
  return subtotal; // {memberId: integer}
}

function renderSubtotals() {
  const subtotal = computeSubtotals();
  const el = document.getElementById("settlement-subtotal-list");
  el.innerHTML = members
    .map((m) => {
      const v = subtotal[m.id] || 0;
      return `<div class="subtotal-card">
      <span class="subtotal-name">${escHtml(m.name)}${m.uid === myUid ? "（あなた）" : ""}</span>
      <span class="subtotal-amt">¥${yen(v)}</span>
    </div>`;
    })
    .join("");
}

function renderSendMpButton() {
  const sentKey = "wk_sent_" + groupId;
  const sent = localStorage.getItem(sentKey) === "1";
  return `<button class="send-mp-btn${sent ? " sent" : ""}" onclick="sendToMoneyPocket()">
    <i class="ti ti-send" aria-hidden="true"></i>${sent ? "送信済み（再送可）" : "自分の分をmoney_pocketに送る"}
  </button>`;
}

/* ══════════════════════════
   money_pocket 連携
   自分が対象者になっている各立替の取り分(整数・>0)を支出として送る
══════════════════════════ */
function tsToDateStr(ts) {
  // createdAtがまだサーバー反映前(null)の場合は今日の日付
  if (ts && typeof ts.toDate === "function") {
    const d = ts.toDate();
    return (
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0")
    );
  }
  const now = new Date();
  return (
    now.getFullYear() +
    "-" +
    String(now.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(now.getDate()).padStart(2, "0")
  );
}

function base64urlEncode(str) {
  const b64 = btoa(unescape(encodeURIComponent(str)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

window.sendToMoneyPocket = function () {
  if (!myMember) return;
  const items = [];
  expenses.forEach((exp) => {
    const targets = Array.isArray(exp.targets) ? exp.targets : [];
    if (!targets.includes(myMember.id)) return;
    const shares = splitExpenseAmounts(exp);
    const myShare = shares[myMember.id] || 0;
    if (myShare <= 0) return;
    items.push({
      date: tsToDateStr(exp.createdAt),
      amount: myShare,
      memo:
        (exp.description || "") +
        "（" +
        (groupData ? groupData.name : "") +
        "）",
      type: "expense",
    });
  });

  if (!items.length) {
    alert("送信対象の立替がありません");
    return;
  }

  const payload = {
    v: 1,
    source: "warikan",
    group: groupData ? groupData.name : "",
    items,
  };
  const json = JSON.stringify(payload);
  const encoded = base64urlEncode(json);
  const url = MP_BASE_URL + "?import=" + encodeURIComponent(encoded);

  try {
    localStorage.setItem("wk_sent_" + groupId, "1");
  } catch (e) {}
  window.open(url, "_blank");
  renderSettlement();
};

/* ══════════════════════════
   INIT
══════════════════════════ */
document.getElementById("header-ver").textContent = VERSION;
