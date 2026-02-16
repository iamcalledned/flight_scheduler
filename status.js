const terminal = document.getElementById("terminal");
const clearButton = document.getElementById("clear");

function appendEntry(message, level = "info") {
    const entry = document.createElement("div");
    entry.className = `entry ${level}`;
    const time = new Date().toLocaleTimeString();
    entry.innerHTML = `<span class="time">${time}</span>${message}`;
    terminal.appendChild(entry);
    terminal.scrollTop = terminal.scrollHeight;
}

chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "matcher-status") {
        return;
    }
    appendEntry(message.text, message.level || "info");
});

appendEntry("Ready. Click Run in the extension popup.");

clearButton.addEventListener("click", () => {
    terminal.innerHTML = "";
    appendEntry("Cleared.");
});
