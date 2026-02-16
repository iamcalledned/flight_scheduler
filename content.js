(() => {
    if (window.__scheduleMatcherLoaded) {
        return;
    }
    window.__scheduleMatcherLoaded = true;

    const TIME_AXIS = buildTimeAxis();
    const HOLIDAY_DATES = [
        "7/4/2025", "9/1/2025", "10/13/2025", "11/11/2025", "11/27/2025", "11/28/2025", "12/24/2025",
        "12/25/2025", "12/26/2025", "12/31/2025", "1/1/2026", "1/19/2026", "2/13/2026", "2/16/2026",
        "2/17/2026", "2/18/2026", "2/19/2026", "2/20/2026", "3/27/2026", "4/3/2026", "4/20/2026",
        "4/21/2026", "4/22/2026", "4/23/2026", "4/24/2026", "5/25/2026", "6/19/2026"
    ];
    const WEEKDAY_LATE_START_CUTOFF = normalizeDate(new Date(2026, 5, 30)); // June 30, 2026
    const FIXED_SLOT_WINDOWS = buildFixedSlotWindows();

    chrome.runtime.onMessage.addListener((message) => {
        if (message?.type !== "run-matcher") {
            return;
        }
        runMatcher(message.config).catch((error) => {
            console.error("Schedule matcher failed:", error);
            alert("Schedule matcher failed. Check console for details.");
        });
    });

    async function runMatcher(config) {
        const planes = config.planes || [];
        const instructors = config.instructors || [];
        const location = config.location;
        const displayDays = config.displayDays || 56;

        if (!planes.length || !instructors.length) {
            alert("Please add at least one aircraft and instructor in the extension popup.");
            return;
        }

        sendStatus("Starting scan...");
        sendStatus(`Requested instructors: ${instructors.map((inst) => inst.name).join(", ")}`);
        sendStatus(`Requested aircraft: ${planes.map((plane) => plane.name).join(", ")}`);

        const tomorrow = normalizeDate(new Date());
        tomorrow.setDate(tomorrow.getDate() + 1);

        const requestedStart = normalizeDate(parseIsoDate(config.startDate));
        const startDate = requestedStart > tomorrow ? requestedStart : tomorrow;
        const endDate = new Date(startDate);
        endDate.setDate(startDate.getDate() + displayDays - 1);
        const allowSameDay = displayDays === 1;
        const minBlocks = Math.round((config.minHours || 2) * 2);
        sendStatus("Fixed slot rule: 8:00-10:30, 10:30-1:00, 1:00-3:30, 3:30-6:00.");
        sendStatus("Weekday rule: through 6/30/2026, starts must be 3:30 PM or later.");

        const fixedSlotBlocks = FIXED_SLOT_WINDOWS[0]?.blocks || 5;
        if (minBlocks > fixedSlotBlocks) {
            sendStatus("Min hours is greater than the fixed 2.5-hour slot length, so no matches will pass.", "error");
        }

        const { planeSchedules, instructorSchedules } = await fetchDailySchedules(
            planes,
            instructors,
            location,
            startDate,
            endDate
        );

        sendStatus(`Plane schedules loaded: ${Object.keys(planeSchedules).length}`);
        const planeCoverage = summarizeScheduleCoverage(planeSchedules);
        sendStatus(`Plane coverage: ${planeCoverage.minDate || "(none)"} -> ${planeCoverage.maxDate || "(none)"} (${planeCoverage.days} days)`);

        sendStatus(`Instructor schedules loaded: ${Object.keys(instructorSchedules).length}`);
        const instructorCoverage = summarizeScheduleCoverage(instructorSchedules);
        sendStatus(`Instructor coverage: ${instructorCoverage.minDate || "(none)"} -> ${instructorCoverage.maxDate || "(none)"} (${instructorCoverage.days} days)`);
        sendStatus(`Instructor day counts: ${summarizeItemDayCounts(instructorSchedules)}`);

        sendStatus("Merging schedules and applying constraints...");

        const allMatches = computeMatches(planeSchedules, instructorSchedules, minBlocks);
        sendStatus(`Raw matches: ${allMatches.length}`);
        const filteredMatches = filterMatchesByConstraint(allMatches, config);
        sendStatus(`Filtered matches: ${filteredMatches.length}`);
        const groupedMatches = groupAndSortMatches(filteredMatches, instructors);

        const rangedMatches = groupedMatches.map((group) => ({
            ...group,
            matches: group.matches.filter((match) => {
                const parsed = parseDateString(match.day);
                if (!parsed) {
                    return false;
                }
                const matchDate = normalizeDate(parsed);
                if (allowSameDay) {
                    return matchDate.getTime() === startDate.getTime();
                }
                return matchDate >= startDate && matchDate <= endDate;
            }),
        })).filter((group) => group.matches.length > 0);

        const sample = rangedMatches[0]?.matches?.[0];
        if (sample) {
            sendStatus(`Sample match date: ${sample.day}`);
        }

        const { minDate, maxDate, invalidDates } = summarizeMatchDates(rangedMatches);
        if (minDate && maxDate) {
            sendStatus(`Match date range: ${minDate} -> ${maxDate}`);
        }
        if (invalidDates > 0) {
            sendStatus(`Invalid match dates: ${invalidDates}`, "error");
        }

        const rangedCount = rangedMatches.reduce((acc, group) => acc + group.matches.length, 0);
        sendStatus(`Matches after date range: ${rangedCount}`);

        displayMatchesPopup(rangedMatches, minBlocks, {
            startDate,
            endDate,
            rawCount: allMatches.length,
            filteredCount: filteredMatches.length,
            rangedCount,
            sampleDate: sample?.day || "(none)",
            matchRange: minDate && maxDate ? `${minDate} -> ${maxDate}` : "(none)",
            invalidDates,
        });
    }

    function buildScheduleUrl(type, id, location, startDate, displayDays) {
        const dateParam = `${startDate.getMonth() + 1}/${startDate.getDate()}/${startDate.getFullYear()}`;
        if (type === "aircraft") {
            return `/AircraftSchedule.asp?aircraft=${id}&location=${location}&date=${dateParam}&display=${displayDays}`;
        }
        return `/InstructorSchedule.asp?instructor=${id}&location=${location}&date=${dateParam}&display=${displayDays}`;
    }

    function filterMatchesByConstraint(matches, config) {
        const hardEndIndex = TIME_AXIS.indexOf("6:00 PM");
        const hardLatestIndex = TIME_AXIS.indexOf("6:00 PM");
        const weekdayLateStartIndex = TIME_AXIS.indexOf("3:30 PM");
        const latestStartIndex = TIME_AXIS.indexOf(formatTimeFrom24(config.latestStart || "18:00"));
        const weekdayEarliestIndex = TIME_AXIS.indexOf(formatTimeFrom24(config.weekdayEarliest || "15:00"));

        return matches.filter((match) => {
            const parsedDate = parseDateString(match.day);
            if (!parsedDate) {
                return false;
            }
            const matchDate = normalizeDate(parsedDate);
            const startIndex = TIME_AXIS.indexOf(match.start);
            const endIndex = TIME_AXIS.indexOf(match.end);

            // Hard stop means the full block must end by 6:00 PM.
            if (hardEndIndex >= 0 && endIndex > hardEndIndex) {
                return false;
            }

            if (hardLatestIndex >= 0 && startIndex >= hardLatestIndex) {
                return false;
            }

            if (config.enforceLatest && latestStartIndex >= 0 && startIndex >= latestStartIndex) {
                return false;
            }

            const isWeekendDay = isWeekend(match.day) || isHoliday(match.day);
            if (!isWeekendDay && matchDate <= WEEKDAY_LATE_START_CUTOFF && weekdayLateStartIndex >= 0) {
                if (startIndex < weekdayLateStartIndex) {
                    return false;
                }
            }
            if (config.enforceWeekday && !isWeekendDay && weekdayEarliestIndex >= 0) {
                if (startIndex < weekdayEarliestIndex) {
                    return false;
                }
            }

            return true;
        });
    }

    function computeMatches(planes, instructors, minBlocks) {
        const results = [];

        for (const [planeName, planeDays] of Object.entries(planes)) {
            for (const [instName, instDays] of Object.entries(instructors)) {
                for (const day of Object.keys(planeDays)) {
                    if (!instDays[day]) continue;

                    const planeTimes = planeDays[day];
                    const instTimes = instDays[day];
                    for (const window of FIXED_SLOT_WINDOWS) {
                        if (window.blocks < minBlocks) {
                            continue;
                        }

                        let isWindowFree = true;
                        for (let i = window.startIndex; i < window.endIndex; i++) {
                            const slot = TIME_AXIS[i];
                            if (!planeTimes[slot] || !instTimes[slot]) {
                                isWindowFree = false;
                                break;
                            }
                        }

                        if (!isWindowFree) {
                            continue;
                        }

                        results.push({
                            day,
                            plane: planeName,
                            instructor: instName,
                            start: window.start,
                            end: window.end,
                            blocks: window.blocks,
                        });
                    }
                }
            }
        }
        return results;
    }

    function buildFixedSlotWindows() {
        const windows = [
            { start: "8:00 AM", end: "10:30 AM" },
            { start: "10:30 AM", end: "1:00 PM" },
            { start: "1:00 PM", end: "3:30 PM" },
            { start: "3:30 PM", end: "6:00 PM" },
        ];

        return windows
            .map((window) => {
                const startIndex = TIME_AXIS.indexOf(window.start);
                const endIndex = TIME_AXIS.indexOf(window.end);
                if (startIndex < 0 || endIndex < 0 || endIndex <= startIndex) {
                    return null;
                }
                return {
                    ...window,
                    startIndex,
                    endIndex,
                    blocks: endIndex - startIndex,
                };
            })
            .filter(Boolean);
    }

    function buildTimeAxis() {
        const slots = [];
        const start = 6;
        const end = 20;
        for (let hr = start; hr < end; hr++) {
            slots.push(formatTime(hr, 0));
            slots.push(formatTime(hr, 30));
        }
        slots.push(formatTime(20, 0));
        slots.push(formatTime(20, 30));
        return slots;
    }

    function formatTime(hr, min) {
        const ampm = hr >= 12 ? "PM" : "AM";
        const h = hr % 12 || 12;
        return `${h}:${min.toString().padStart(2, "0")} ${ampm}`;
    }

    function formatTimeFrom24(time24) {
        const [hours, minutes] = time24.split(":").map(Number);
        return formatTime(hours, minutes || 0);
    }

    async function fetchDailySchedules(planes, instructors, location, startDate, endDate) {
        const planeSchedules = Object.fromEntries(planes.map((plane) => [plane.name, {}]));
        const instructorSchedules = Object.fromEntries(instructors.map((inst) => [inst.name, {}]));
        const planeNames = planes.map((plane) => plane.name);
        const instructorNames = instructors.map((inst) => inst.name);

        const cursor = normalizeDate(startDate);
        const finalDay = normalizeDate(endDate);
        const totalDays = Math.floor((finalDay - cursor) / (24 * 60 * 60 * 1000)) + 1;
        let processedDays = 0;

        while (cursor <= finalDay) {
            const day = normalizeDate(cursor);
            const dayStr = `${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`;
            const url = `/schedule.asp?location=${encodeURIComponent(location)}&date=${encodeURIComponent(dayStr)}`;
            processedDays += 1;

            sendStatus(`Fetching daily schedule ${processedDays}/${totalDays}: ${dayStr}`);
            await new Promise((resolve) => setTimeout(resolve, 80));

            const resp = await fetch(url, { credentials: "same-origin" });
            const html = await resp.text();

            const parser = new DOMParser();
            const doc = parser.parseFromString(html, "text/html");
            const table = doc.getElementById("schedule");
            if (!table) {
                sendStatus(`No schedule table for ${dayStr}`, "error");
                cursor.setDate(cursor.getDate() + 1);
                continue;
            }

            const { planeDaySlots, instructorDaySlots } = parseMainScheduleDay(table, planeNames, instructorNames);

            for (const planeName of planeNames) {
                const slots = planeDaySlots[planeName];
                if (slots) {
                    planeSchedules[planeName][dayStr] = slots;
                }
            }
            for (const instructorName of instructorNames) {
                const slots = instructorDaySlots[instructorName];
                if (slots) {
                    instructorSchedules[instructorName][dayStr] = slots;
                }
            }

            cursor.setDate(cursor.getDate() + 1);
        }

        return { planeSchedules, instructorSchedules };
    }

    function parseMainScheduleDay(table, requestedPlaneNames, requestedInstructorNames) {
        const rows = Array.from(table.querySelectorAll("tr"));
        const planeDaySlots = {};
        const instructorDaySlots = {};
        let mode = null;

        for (const row of rows) {
            const cells = Array.from(row.querySelectorAll("td,th"));
            if (cells.length < 2) continue;

            const label = (cells[0].textContent || "").trim();
            if (!label) continue;

            if (/tail number/i.test(label)) {
                mode = "plane";
                continue;
            }
            if (/instructors/i.test(label)) {
                mode = "instructor";
                continue;
            }

            if (mode === "plane") {
                const matchedPlane = findMatchingRequestedName(label, requestedPlaneNames);
                if (matchedPlane) {
                    planeDaySlots[matchedPlane] = parseAvailabilityRow(cells);
                }
            } else if (mode === "instructor") {
                const matchedInstructor = findMatchingRequestedName(label, requestedInstructorNames);
                if (matchedInstructor) {
                    instructorDaySlots[matchedInstructor] = parseAvailabilityRow(cells);
                }
            }
        }

        return { planeDaySlots, instructorDaySlots };
    }

    function findMatchingRequestedName(label, requestedNames) {
        const normalizedLabel = normalizeLabel(label);
        for (const requested of requestedNames) {
            const normalizedRequested = normalizeLabel(requested);
            if (normalizedLabel.includes(normalizedRequested) || normalizedRequested.includes(normalizedLabel)) {
                return requested;
            }
        }
        return null;
    }

    function parseAvailabilityRow(cells) {
        const slots = Object.fromEntries(TIME_AXIS.map((t) => [t, true]));
        let timeIndex = 0;

        for (let i = 1; i < cells.length && timeIndex < TIME_AXIS.length; i++) {
            const cell = cells[i];
            const text = (cell.textContent || "").trim();
            const title = cell.getAttribute("title") || "";
            const className = (cell.getAttribute("class") || "").toLowerCase();
            const colspan = parseInt(cell.getAttribute("colspan") || "1", 10);
            const isBlocked = className.includes("cr")
                || /reserved|down\s*time|maintenance|dispatch|standby|test|booked|closed/i.test(`${text} ${title}`)
                || text !== "";

            for (let c = 0; c < colspan; c++) {
                const slot = TIME_AXIS[timeIndex + c];
                if (!slot) continue;
                if (isBlocked) {
                    slots[slot] = false;
                }
            }
            timeIndex += colspan;
        }

        return slots;
    }

    async function fetchSchedules(items, typeLabel, location, startDate, endDate, displayDays) {
        const schedules = {};
        const MAX_CHUNK_DAYS = 7;

        for (const item of items) {
            schedules[item.name] = {};
            const cursor = normalizeDate(startDate);
            const finalDay = normalizeDate(endDate);

            while (cursor <= finalDay) {
                const remainingDays = Math.floor((finalDay - cursor) / (24 * 60 * 60 * 1000)) + 1;
                const chunkDays = Math.max(1, Math.min(displayDays || MAX_CHUNK_DAYS, MAX_CHUNK_DAYS, remainingDays));
                const chunkStart = normalizeDate(cursor);
                const url = buildScheduleUrl(item.type, item.id, location, chunkStart, chunkDays);

                sendStatus(`Fetching ${typeLabel}: ${item.name} (${chunkStart.toLocaleDateString()} +${chunkDays - 1}d)...`);
                await new Promise((resolve) => setTimeout(resolve, 100));

                const resp = await fetch(url, { credentials: "same-origin" });
                const html = await resp.text();

                const parser = new DOMParser();
                const doc = parser.parseFromString(html, "text/html");
                const table = doc.getElementById("schedule");
                const pageDate = findScheduleDate(doc) || "(unknown)";

                sendStatus(`Requested: ${url} -> ${resp.url}`);
                sendStatus(`Page date for ${item.name}: ${pageDate}`);

                if (table) {
                    const parsed = parseScheduleTable(table, doc, item.name, pageDate);
                    mergeScheduleDays(schedules[item.name], parsed);
                    const stats = summarizeSchedule(schedules[item.name]);
                    sendStatus(`${item.name}: ${stats.days} day(s), ${stats.blocked} blocked slots`);
                } else {
                    console.warn(`Could not find schedule table for: ${item.name}`);
                }

                cursor.setDate(cursor.getDate() + chunkDays);
            }
        }
        return schedules;
    }

    function mergeScheduleDays(target, source) {
        for (const [dateKey, slots] of Object.entries(source || {})) {
            if (!target[dateKey]) {
                target[dateKey] = { ...slots };
                continue;
            }
            for (const slot of TIME_AXIS) {
                const existing = target[dateKey][slot] !== false;
                const incoming = slots[slot] !== false;
                target[dateKey][slot] = existing && incoming;
            }
        }
    }

    function parseScheduleTable(table, doc, itemName, pageDateOverride) {
        const rows = Array.from(table.querySelectorAll("tr"));
        const data = {};
        const fallbackDate = pageDateOverride || findScheduleDate(doc);
        let currentDate = fallbackDate;
        const normalizedItemName = normalizeLabel(itemName);
        const likelyMainSchedule = rows.some((row) => /Tail Number|Instructors/i.test(row.textContent || ""));

        for (const row of rows) {
            const cells = Array.from(row.querySelectorAll("td"));
            if (cells.length < 3) continue;

            const firstCellText = cells[0].textContent.trim();
            const firstCellDateMatch = firstCellText.match(/^(\d{1,2}\/\d{1,2}\/\d{4})/);
            const firstCellLooksLikeDate = Boolean(firstCellDateMatch);

            // Some views include mixed resources in one table. Keep only the requested
            // resource rows when the first column is a label instead of a date.
            if (likelyMainSchedule && !firstCellLooksLikeDate && normalizedItemName && looksLikeResourceRow(firstCellText)) {
                const normalizedFirstCell = normalizeLabel(firstCellText);
                if (!normalizedFirstCell.includes(normalizedItemName)) {
                    continue;
                }
            }

            const rowText = row.textContent || "";
            const match = rowText.match(/(\d{1,2}\/\d{1,2}\/\d{4})/);
            if (match) {
                currentDate = match[1];
            }

            const dateStr = currentDate || fallbackDate;
            if (!dateStr) continue;
            if (!data[dateStr]) {
                data[dateStr] = Object.fromEntries(TIME_AXIS.map((t) => [t, true]));
            }

            let timeIndex = 0;
            for (let i = 1; i < cells.length; i++) {
                const cell = cells[i];
                const text = cell.textContent.trim();
                const title = cell.getAttribute("title") || "";
                const colspan = parseInt(cell.getAttribute("colspan") || "1", 10);

                const className = (cell.getAttribute("class") || "").toLowerCase();
                const isBlockedText = /reserved|down\s*time|maintenance|dispatch|standby|test|booked|closed/i.test(`${text} ${title}`);

                if (title.includes("to")) {
                    const [start, end] = title.split(" to ").map((t) => t.trim());
                    blockRange(data[dateStr], start, end);
                } else if (className.includes("cr") || isBlockedText || text !== "") {
                    for (let c = 0; c < colspan; c++) {
                        const slot = TIME_AXIS[timeIndex + c];
                        if (slot) data[dateStr][slot] = false;
                    }
                }
                timeIndex += colspan;
            }
        }
        return adjustDateOffsetIfNeeded(data, pageDateOverride);
    }

    function normalizeLabel(value) {
        if (!value) return "";
        return value
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, "")
            .replace(/\s+/g, " ")
            .trim();
    }

    function looksLikeResourceRow(value) {
        if (!value) return false;
        if (/\d{1,2}\/\d{1,2}\/\d{4}/.test(value)) return false;
        if (/\d{1,2}:\d{2}\s*(AM|PM)/i.test(value)) return false;
        return /[a-z]/i.test(value);
    }

    function adjustDateOffsetIfNeeded(data, pageDateOverride) {
        if (!pageDateOverride) {
            return data;
        }
        const dates = Object.keys(data);
        if (dates.length === 0) {
            return data;
        }
        const minDate = dates
            .map((value) => parseDateString(value))
            .filter(Boolean)
            .sort((a, b) => a - b)[0];
        const pageDate = parseDateString(pageDateOverride);
        if (!minDate || !pageDate) {
            return data;
        }

        const deltaDays = Math.round((pageDate - minDate) / (24 * 60 * 60 * 1000));
        if (deltaDays === 0 || Math.abs(deltaDays) > 2) {
            return data;
        }

        const shifted = {};
        for (const [dateStr, slots] of Object.entries(data)) {
            const parsed = parseDateString(dateStr);
            if (!parsed) {
                shifted[dateStr] = slots;
                continue;
            }
            const shiftedDate = new Date(parsed);
            shiftedDate.setDate(shiftedDate.getDate() + deltaDays);
            const newKey = `${shiftedDate.getMonth() + 1}/${shiftedDate.getDate()}/${shiftedDate.getFullYear()}`;
            shifted[newKey] = slots;
        }
        return shifted;
    }

    function findScheduleDate(doc) {
        if (!doc) return null;
        const form = doc.querySelector("form[name='frmSchedule']");
        const action = form?.getAttribute("action") || "";
        const actionMatch = action.match(/date=(\d{1,2}\/\d{1,2}\/\d{4})/);
        if (actionMatch) {
            return actionMatch[1];
        }
        const bodyText = doc.body?.innerHTML || "";
        const bodyMatch = bodyText.match(/\b(\d{1,2}\/\d{1,2}\/\d{4})\b/);
        return bodyMatch ? bodyMatch[1] : null;
    }

    function blockRange(map, start, end) {
        let blocking = false;
        for (const t of TIME_AXIS) {
            if (t === end) {
                break;
            }
            if (t === start) {
                blocking = true;
            }
            if (blocking) {
                map[t] = false;
            }
        }
    }

    function groupAndSortMatches(matches, preferredInstructors) {
        const grouped = {};
        for (const match of matches) {
            if (!grouped[match.instructor]) grouped[match.instructor] = {};
            if (!grouped[match.instructor][match.day]) grouped[match.instructor][match.day] = [];
            grouped[match.instructor][match.day].push(match);
        }

        const sortedInstructors = preferredInstructors.map((inst) => inst.name);
        const finalResults = [];

        for (const instName of sortedInstructors) {
            if (grouped[instName]) {
                const dates = Object.keys(grouped[instName]).sort((a, b) => new Date(a) - new Date(b));

                for (const date of dates) {
                    grouped[instName][date].sort((a, b) => {
                        if (a.plane !== b.plane) return a.plane.localeCompare(b.plane);
                        const timeIndexA = TIME_AXIS.indexOf(a.start);
                        const timeIndexB = TIME_AXIS.indexOf(b.start);
                        return timeIndexA - timeIndexB;
                    });

                    finalResults.push({
                        instructor: instName,
                        date,
                        matches: grouped[instName][date],
                    });
                }
            }
        }
        return finalResults;
    }

    function isHoliday(dateStr) {
        return HOLIDAY_DATES.includes(dateStr);
    }

    function isWeekend(dateStr) {
        const parsed = parseDateString(dateStr);
        if (!parsed) {
            return false;
        }
        const day = parsed.getDay();
        return day === 0 || day === 6;
    }

    function normalizeDate(date) {
        const normalized = new Date(date);
        normalized.setHours(0, 0, 0, 0);
        return normalized;
    }

    function parseIsoDate(value) {
        if (!value) return new Date();
        const match = value.match(/(\d{4})-(\d{2})-(\d{2})/);
        if (!match) return new Date(value);
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        return new Date(year, month - 1, day);
    }

    function parseDateString(value) {
        if (!value) return null;
        const match = value.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
        if (!match) return null;
        const month = Number(match[1]);
        const day = Number(match[2]);
        const year = Number(match[3]);
        return new Date(year, month - 1, day);
    }

    function summarizeSchedule(schedule) {
        let blocked = 0;
        let days = 0;
        for (const daySlots of Object.values(schedule)) {
            days += 1;
            for (const value of Object.values(daySlots)) {
                if (!value) blocked += 1;
            }
        }
        return { days, blocked };
    }

    function summarizeMatchDates(groups) {
        let min = null;
        let max = null;
        let invalid = 0;
        for (const group of groups) {
            for (const match of group.matches) {
                const parsed = parseDateString(match.day);
                if (!parsed) {
                    invalid++;
                    continue;
                }
                const time = parsed.getTime();
                if (min === null || time < min) min = time;
                if (max === null || time > max) max = time;
            }
        }
        return {
            minDate: min ? new Date(min).toLocaleDateString() : null,
            maxDate: max ? new Date(max).toLocaleDateString() : null,
            invalidDates: invalid,
        };
    }

    function summarizeScheduleCoverage(schedulesByItem) {
        const uniqueDates = new Set();
        for (const itemDays of Object.values(schedulesByItem || {})) {
            for (const dateStr of Object.keys(itemDays || {})) {
                if (parseDateString(dateStr)) {
                    uniqueDates.add(dateStr);
                }
            }
        }
        const parsedDates = Array.from(uniqueDates)
            .map((value) => parseDateString(value))
            .filter(Boolean)
            .sort((a, b) => a - b);
        return {
            days: parsedDates.length,
            minDate: parsedDates[0] ? parsedDates[0].toLocaleDateString() : null,
            maxDate: parsedDates[parsedDates.length - 1] ? parsedDates[parsedDates.length - 1].toLocaleDateString() : null,
        };
    }

    function summarizeItemDayCounts(schedulesByItem) {
        return Object.entries(schedulesByItem || {})
            .map(([name, dayMap]) => `${name}: ${Object.keys(dayMap || {}).length}`)
            .join(" | ");
    }

    function displayMatchesPopup(groupedMatches, minBlocks, diagnostics) {
        const resultsWindow = window.open("", "ScheduleMatcherResults", "width=900,height=650,scrollbars=yes,resizable=yes");
        if (!resultsWindow) {
            sendStatus("Popup blocked. Allow popups for this site.", "error");
            return;
        }

        const totalMatches = groupedMatches.reduce((acc, group) => acc + group.matches.length, 0);
        let htmlContent = `
            <div id="content">
                <div class="close-btn" style="position: sticky; top: 0; background-color: white; padding: 10px 0; text-align: right; z-index: 10;">
                    <button onclick="window.close()" style="padding: 8px 15px; background-color: #f44336; color: white; border: none; border-radius: 4px; cursor: pointer;">
                        Close Results
                    </button>
                    <button id="download" style="padding: 8px 15px; margin-left: 8px; background-color: #2f6fed; color: white; border: none; border-radius: 4px; cursor: pointer;">
                        Download CSV
                    </button>
                </div>
                <h2>Found Availability Slots</h2>
                <p>Total of ${totalMatches} matching windows (>= ${minBlocks * 0.5} hours).</p>
        `;

        if (diagnostics) {
            htmlContent += `
                <div style="font-size:12px; background:#f4f7fb; border:1px solid #d6e2f0; padding:10px; border-radius:6px; margin-bottom:12px;">
                    <strong>Debug</strong><br>
                    Start: ${diagnostics.startDate.toLocaleDateString()}<br>
                    End: ${diagnostics.endDate.toLocaleDateString()}<br>
                    Raw: ${diagnostics.rawCount} | Filtered: ${diagnostics.filteredCount} | In range: ${diagnostics.rangedCount}<br>
                    Sample date: ${diagnostics.sampleDate}<br>
                    Match range: ${diagnostics.matchRange}<br>
                    Invalid dates: ${diagnostics.invalidDates}
                </div>
            `;
        }

        if (groupedMatches.length === 0) {
            htmlContent += `<p style="font-weight: bold; color: #D32F2F;">No matches found that meet all constraints.</p>`;
        } else {
            let lastInstructor = null;

            groupedMatches.forEach((group) => {
                const isNewInstructor = group.instructor !== lastInstructor;

                if (isNewInstructor) {
                    if (lastInstructor !== null) {
                        htmlContent += `<hr style="margin: 20px 0; border: 0; border-top: 3px solid #4CAF50;">`;
                    }
                    htmlContent += `
                        <h3 style="color: #007bff; margin-top: 15px; margin-bottom: 5px; padding-bottom: 5px; border-bottom: 1px dashed #007bff; font-size: 1.3em;">
                            Instructor: ${group.instructor}
                        </h3>
                    `;
                    lastInstructor = group.instructor;
                }

                htmlContent += `
                    <h4 style="color: #333; margin-top: 15px; margin-bottom: 5px; font-size: 1.1em;">
                        Date: ${group.date}
                    </h4>
                    <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 15px;">
                        <thead>
                            <tr>
                                <th style="padding: 6px 8px; background-color: #e0e0e0; border-bottom: 1px solid #aaa; text-align: left; width: 30%;">Plane</th>
                                <th style="padding: 6px 8px; background-color: #e0e0e0; border-bottom: 1px solid #aaa; text-align: left; width: 45%;">Time Window</th>
                                <th style="padding: 6px 8px; background-color: #e0e0e0; border-bottom: 1px solid #aaa; text-align: left; width: 25%;">Length (hrs)</th>
                            </tr>
                        </thead>
                        <tbody>
                `;

                group.matches.forEach((match, index) => {
                    const lengthHours = (match.blocks * 30 / 60).toFixed(1);
                    const bgColor = index % 2 === 0 ? "#ffffff" : "#f0f0f0";

                    htmlContent += `
                        <tr style="background-color: ${bgColor};">
                            <td style="padding: 6px 8px; border-bottom: 1px solid #eee; font-weight: 500;">${match.plane}</td>
                            <td style="padding: 6px 8px; border-bottom: 1px solid #eee;">${match.start} - ${match.end}</td>
                            <td style="padding: 6px 8px; border-bottom: 1px solid #eee;">${lengthHours}</td>
                        </tr>
                    `;
                });

                htmlContent += `</tbody></table>`;
            });
        }

        htmlContent += `</div>`;

        resultsWindow.document.open();
        resultsWindow.document.write(`
            <html>
            <head>
                <title>Availability Matches</title>
                <style>
                    body { font-family: Arial, sans-serif; background-color: #f0f0f0; margin: 0; padding: 0; }
                    #content { background-color: white; padding: 20px; border-radius: 8px; box-shadow: 0 4px 8px rgba(0,0,0,0.1); }
                    h2 { color: #4CAF50; margin-bottom: 5px; margin-top: 0; font-size: 1.5em; }
                    h3 { color: #007bff; margin-top: 15px; margin-bottom: 5px; padding-bottom: 5px; border-bottom: 1px dashed #007bff; }
                    h4 { color: #333; margin-top: 15px; margin-bottom: 5px; font-size: 1.1em;}
                    p { font-size: 14px; }
                    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 15px;}
                    th, td { padding: 6px 8px; border-bottom: 1px solid #eee; text-align: left;}
                    th { background-color: #e0e0e0; border-bottom: 1px solid #aaa; }
                    tr:nth-child(even) { background-color: #f9f9f9; }
                </style>
            </head>
            <body>
                ${htmlContent}
                <script>
                    const rows = ${JSON.stringify(groupedMatches)};
                    const downloadButton = document.getElementById('download');
                    if (downloadButton) {
                        downloadButton.addEventListener('click', () => {
                            const flat = [];
                            rows.forEach(group => {
                                group.matches.forEach(match => {
                                    flat.push({
                                        instructor: group.instructor,
                                        date: group.date,
                                        plane: match.plane,
                                        start: match.start,
                                        end: match.end,
                                        hours: (match.blocks * 30 / 60).toFixed(1)
                                    });
                                });
                            });
                            const header = ['instructor','date','plane','start','end','hours'];
                            const csv = [header.join(',')].concat(flat.map(item => header.map(h => item[h]).join(','))).join('\n');
                            const blob = new Blob([csv], { type: 'text/csv' });
                            const url = URL.createObjectURL(blob);
                            const link = document.createElement('a');
                            link.href = url;
                            link.download = 'schedule_matches.csv';
                            link.click();
                            URL.revokeObjectURL(url);
                        });
                    }
                </script>
            </body>
            </html>
        `);
        resultsWindow.document.close();
        resultsWindow.focus();

        sendStatus(`Done. Found ${totalMatches} matching windows.`);
    }

    function sendStatus(text, level = "info") {
        chrome.runtime.sendMessage({
            type: "matcher-status",
            text,
            level,
        });
    }
})();
