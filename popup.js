const DEFAULT_CONFIG = {
    location: "23",
    startDate: getTomorrowISODate(),
    endDate: addDaysISODate(getTomorrowISODate(), 56),
    minHours: 2.5,
    latestStart: "18:00",
    weekdayEarliest: "15:00",
    enforceLatest: true,
    enforceWeekday: true,
    displayDays: 56,
    planes: [
        { name: "N470U 72R", id: "131" },
        { name: "N369TW 72S", id: "172" },
        { name: "N503SP 72S", id: "143" },
        { name: "N53569 72S", id: "161" },
        { name: "N129WS G1K", id: "144" },
    ],
    instructors: [
        { name: "Matt M.", id: "4782" },
        { name: "Zachary K.", id: "5196" },
        { name: "Harry S.", id: "4928" },
    ],
};
const CONFIG_VERSION = 2;

const elements = {
    location: document.getElementById("location"),
    startDate: document.getElementById("startDate"),
    endDate: document.getElementById("endDate"),
    minHours: document.getElementById("minHours"),
    latestStart: document.getElementById("latestStart"),
    weekdayEarliest: document.getElementById("weekdayEarliest"),
    enforceLatest: document.getElementById("enforceLatest"),
    enforceWeekday: document.getElementById("enforceWeekday"),
    planes: document.getElementById("planes"),
    instructors: document.getElementById("instructors"),
    displayDays: document.getElementById("displayDays"),
    save: document.getElementById("save"),
    reset: document.getElementById("reset"),
    run: document.getElementById("run"),
    status: document.getElementById("status"),
};

function getTomorrowISODate() {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    return tomorrow.toISOString().slice(0, 10);
}

function addDaysISODate(startIso, days) {
    const date = new Date(startIso);
    date.setDate(date.getDate() + days - 1);
    return date.toISOString().slice(0, 10);
}

function parseLines(text) {
    return text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const [name, id] = line.split(",").map((part) => part.trim());
            return { name, id };
        })
        .filter((item) => item.name && item.id);
}

function formatLines(items) {
    return items.map((item) => `${item.name},${item.id}`).join("\n");
}

function setStatus(message) {
    elements.status.textContent = message;
}

function setForm(config) {
    elements.location.value = config.location;
    elements.startDate.value = config.startDate;
    elements.endDate.value = config.endDate;
    elements.minHours.value = config.minHours;
    elements.latestStart.value = config.latestStart;
    elements.weekdayEarliest.value = config.weekdayEarliest;
    elements.enforceLatest.checked = config.enforceLatest;
    elements.enforceWeekday.checked = config.enforceWeekday;
    elements.planes.value = formatLines(config.planes);
    elements.instructors.value = formatLines(config.instructors);
    elements.displayDays.value = config.displayDays;
    syncDateConstraints();
}

function readForm() {
    const displayDays = Number(elements.displayDays.value) || DEFAULT_CONFIG.displayDays;
    const startDate = elements.startDate.value;
    const endDate = addDaysISODate(startDate, displayDays);
    return {
        location: elements.location.value.trim(),
        startDate,
        endDate,
        minHours: Number(elements.minHours.value),
        latestStart: elements.latestStart.value,
        weekdayEarliest: elements.weekdayEarliest.value,
        enforceLatest: elements.enforceLatest.checked,
        enforceWeekday: elements.enforceWeekday.checked,
        displayDays,
        planes: parseLines(elements.planes.value),
        instructors: parseLines(elements.instructors.value),
    };
}

function syncDateConstraints() {
    const tomorrow = getTomorrowISODate();
    elements.startDate.min = tomorrow;
    if (!elements.startDate.value || elements.startDate.value < tomorrow) {
        elements.startDate.value = tomorrow;
    }
    const displayDays = Number(elements.displayDays.value) || DEFAULT_CONFIG.displayDays;
    elements.endDate.value = addDaysISODate(elements.startDate.value, displayDays);
}

function validate(config) {
    if (!config.location) return "Location is required.";
    if (!config.startDate || !config.endDate) return "Start and end dates are required.";
    if (!config.planes.length) return "Add at least one aircraft.";
    if (!config.instructors.length) return "Add at least one instructor.";
    return null;
}

function sanitizeItems(items) {
    const result = [];
    const seenIds = new Set();
    for (const item of items || []) {
        const name = item?.name?.trim();
        const id = item?.id?.trim();
        if (!name || !id || seenIds.has(id)) continue;
        seenIds.add(id);
        result.push({ name, id });
    }
    return result;
}

function mergeWithDefaults(items, defaults) {
    return sanitizeItems([...(items || []), ...defaults]);
}

function normalizeForSave(config) {
    return {
        ...config,
        planes: sanitizeItems(config.planes),
        instructors: sanitizeItems(config.instructors),
        configVersion: CONFIG_VERSION,
    };
}

function migrateStoredConfig(stored) {
    const base = {
        ...DEFAULT_CONFIG,
        ...(stored || {}),
        planes: sanitizeItems(stored?.planes?.length ? stored.planes : DEFAULT_CONFIG.planes),
        instructors: sanitizeItems(stored?.instructors?.length ? stored.instructors : DEFAULT_CONFIG.instructors),
    };

    // Older saved configs can contain partial lists; merge defaults back in once.
    if (!stored?.configVersion || stored.configVersion < CONFIG_VERSION) {
        base.planes = mergeWithDefaults(base.planes, DEFAULT_CONFIG.planes);
        base.instructors = mergeWithDefaults(base.instructors, DEFAULT_CONFIG.instructors);
    }
    return normalizeForSave(base);
}

async function loadConfig() {
    const data = await chrome.storage.sync.get("matcherConfig");
    const stored = data.matcherConfig;
    const config = migrateStoredConfig(stored);

    if (!config.startDate) {
        config.startDate = DEFAULT_CONFIG.startDate;
        config.endDate = DEFAULT_CONFIG.endDate;
    }
    if (!stored || JSON.stringify(stored) !== JSON.stringify(config)) {
        await chrome.storage.sync.set({ matcherConfig: config });
    }
    setForm(config);
}

async function saveConfig(config) {
    await chrome.storage.sync.set({ matcherConfig: normalizeForSave(config) });
}

async function runMatcher() {
    const config = readForm();
    const error = validate(config);
    if (error) {
        setStatus(error);
        return;
    }

    setStatus("Running on schedule page...");
    await saveConfig(config);

    chrome.runtime.sendMessage({ type: "run-matcher", config }, (response) => {
        if (!response?.ok) {
            setStatus(response?.error || "Failed to start matcher.");
            return;
        }
        setStatus("Sent to schedule page.");
    });
}

loadConfig().catch(() => setForm(DEFAULT_CONFIG));

elements.startDate.addEventListener("change", () => {
    syncDateConstraints();
});

elements.displayDays.addEventListener("change", () => {
    syncDateConstraints();
});

elements.save.addEventListener("click", async () => {
    const config = readForm();
    const error = validate(config);
    if (error) {
        setStatus(error);
        return;
    }
    await saveConfig(config);
    setStatus("Saved.");
    elements.endDate.value = config.endDate;
});

elements.reset.addEventListener("click", async () => {
    const defaults = normalizeForSave({ ...DEFAULT_CONFIG });
    setForm(defaults);
    await saveConfig(defaults);
    setStatus("Reset to defaults.");
});

elements.run.addEventListener("click", () => runMatcher());
