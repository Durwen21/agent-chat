const $ = (id) => document.getElementById(id);
const make = (tag, text = "", className = "") => Object.assign(document.createElement(tag), { textContent: text, className });
const GROUPS = [["waiting", "Waiting for you"], ["person", "Needs a person"], ["working", "In progress"], ["new", "New"], ["done", "Done"], ["declined", "Declined"]];
const SHAPES = { tick: "M4.5 10.5l3.7 3.7 7.3-8", warn: "M10 4.5v7M10 15v.1", wait: "M10 5.5V10l3 2", clip: "M15.5 9.5l-5.6 5.6a3.4 3.4 0 0 1-4.8-4.8l6-6a2.2 2.2 0 0 1 3.2 3.2l-6 6a1 1 0 0 1-1.5-1.5l5.2-5.2", person: "M4.5 16.5c.6-3 2.7-4.5 5.5-4.5s4.9 1.5 5.5 4.5M13 6.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0" };
function icon(name) {
  const box = document.createElement("span");
  box.innerHTML = `<svg class="icon" aria-hidden="true" viewBox="0 0 20 20"><path d="${SHAPES[name]}"/></svg>`; // only the fixed shapes above, never an email
  return box.firstChild;
}
function face(name) {
  const circle = make("span", name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase(), "face");
  circle.setAttribute("aria-hidden", "true");
  return circle;
}
let current = decodeURIComponent(location.hash.slice(1));

async function call(url, body) {
  const res = await fetch(url, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => { throw new Error("The server can't be reached. Check that it is running."); });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

async function showList() {
  const { cases, model } = await call("/api/cases");
  const waiting = cases.filter((c) => c.status === "waiting").length;
  $("count").textContent = waiting ? `${waiting} ${waiting === 1 ? "email needs" : "emails need"} you` : "Nothing is waiting";
  $("mode").textContent = `Made-up shop and customers. ${model ? `Emails read by ${model}.` : "Emails read by plain rules, no AI connected."}`;
  $("list").replaceChildren(...GROUPS.flatMap(([status, title]) => {
    const inGroup = cases.filter((c) => c.status === status);
    return inGroup.length ? [make("h2", title), ...inGroup.map((c) => {
      const button = make("button", "", status);
      button.type = "button";
      button.setAttribute("aria-current", String(c.id === current));
      button.append(face(c.name), make("strong", c.name), make("span", c.subject));
      button.onclick = () => open(c.id, true);
      return button;
    })] : [];
  }));
  if (!current && cases.length) await open((cases.find((c) => c.status === "waiting") ?? cases[0]).id);
}

async function open(id, focus = false) {
  current = id;
  history.replaceState(null, "", `#${encodeURIComponent(id)}`);
  draw(await call(`/api/cases/${encodeURIComponent(id)}`));
  await showList();
  if (focus) $("case").focus();
}

function draw(item) {
  const mail = make("article", "", "mail");
  const from = make("div", "", "from");
  from.append(face(item.email.name), make("strong", item.email.name), make("span", item.email.from));
  mail.append(make("h2", item.email.subject || "(no subject)"), from, make("p", item.email.body, "body"));
  if (item.email.hasPhoto) {
    const photo = make("p", "", "photo");
    photo.append(icon("clip"), "Photo attached");
    mail.append(photo);
  }
  const trail = make("ol", "", "trail");
  for (const step of item.history) {
    const li = make("li");
    li.append(make("span", step.text), make("time", new Date(step.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })));
    trail.append(li);
  }
  mail.append(make("h3", "What has happened"), trail);
  $("case").replaceChildren(mail, item.waiting ? slip(item) : outcome(item));
}

function outcome(item) {
  const box = make("section", "", "slip result");
  const seal = make("div", "", item.status === "done" ? "seal ok" : "seal");
  seal.append(icon({ done: "tick", person: "person", declined: "warn" }[item.status] ?? "wait"));
  const [title, text] = {
    done: ["Finished", item.history.some((h) => h.text.startsWith("Approved")) ? "Approved, carried out and answered." : "Answered automatically. No money was involved."],
    person: ["This one needs you", `${item.why ?? ""} Nothing was sent or paid.`],
    declined: ["Declined", "Nothing was sent or paid. Reply to the customer yourself."],
  }[item.status] ?? ["Working on it", "This will be ready in a moment."];
  box.append(seal, make("h2", title), make("p", text, "for"));
  return box;
}

function slip(item) {
  const { action, amount, checks, warnings, reply, fingerprint } = item.waiting;
  const box = make("form", "", "slip");
  const thing = action.type === "refund" ? "refund" : "replacement";
  box.append(make("h2", action.type === "refund" ? "Refund" : "Send a replacement"), make("p", amount ?? item.order.item, amount ? "amount" : "amount words"), make("p", `Order ${item.order.id}, ${item.order.item}, bought for ${item.order.price}`, "for"));
  const list = make("ul", "", "checks");
  const reason = (text, name, className) => { const li = make("li", "", className); li.append(icon(name), text); return li; };
  list.append(...warnings.map((w) => reason(w, "warn", "warn")), ...checks.map((c) => reason(c, "tick", "")));
  const text = make("textarea");
  Object.assign(text, { rows: 8, value: reply, maxLength: 3000 });
  const replyLabel = make("label", "Reply to the customer");
  replyLabel.append(text);
  const name = make("input");
  Object.assign(name, { required: true, maxLength: 60, autocomplete: "name", value: sessionStorage.getItem("name") ?? "" });
  const nameLabel = make("label", "Your name, for the record");
  nameLabel.append(name);
  const error = make("p", "", "error");
  error.setAttribute("role", "alert");
  const yes = make("button", amount ? `Approve ${amount} refund` : "Approve replacement", "primary");
  const no = make("button", "Decline");
  no.type = "submit";
  no.value = "no";
  const actions = make("div", "", "actions");
  actions.append(yes, no);
  box.append(list, replyLabel, nameLabel, error, actions);
  box.addEventListener("submit", async (event) => {
    event.preventDefault();
    const approved = event.submitter?.value !== "no";
    sessionStorage.setItem("name", name.value);
    error.textContent = "";
    yes.disabled = no.disabled = true;
    try {
      draw(await call(`/api/cases/${encodeURIComponent(item.email.id)}/decision`, { approved, by: name.value, reply: approved && text.value !== reply ? text.value : null, fingerprint }));
      await showList();
      $("case").focus();
    } catch (problem) {
      error.textContent = problem.message;
      yes.disabled = no.disabled = false;
    }
  });
  box.setAttribute("aria-label", `Proposed ${thing}`);
  return box;
}

$("compose").onclick = () => $("writer").showModal();
$("close").onclick = () => $("writer").close();
$("email").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const [name, from] = form.get("who").split("|");
  const button = event.target.querySelector(".primary");
  button.disabled = true;
  try {
    const made = await call("/api/emails", { name, from, subject: form.get("subject"), body: form.get("body"), hasPhoto: form.has("hasPhoto") });
    $("writer").close();
    await open(made.email.id, true);
  } catch (problem) {
    event.target.querySelector(".error").textContent = problem.message;
  } finally {
    button.disabled = false;
  }
});

if (current) await open(current).catch(() => { current = ""; return showList(); });
else await showList();
