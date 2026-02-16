chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "run-matcher") {
        return;
    }

    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
        const tab = tabs[0];
        if (!tab?.id) {
            sendResponse({ ok: false, error: "No active tab found." });
            return;
        }
        if (!tab.url || !/^https:\/\/ha\.kal-soft\.com\//i.test(tab.url)) {
            sendResponse({
                ok: false,
                error: "Open the Horizon scheduler site (ha.kal-soft.com) in the active tab, then run again.",
            });
            return;
        }

        try {
            await chrome.windows.create({
                url: chrome.runtime.getURL("status.html"),
                type: "popup",
                width: 480,
                height: 640,
            });

            await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                files: ["content.js"],
            });

            chrome.tabs.sendMessage(tab.id, {
                type: "run-matcher",
                config: message.config,
            });

            sendResponse({ ok: true });
        } catch (error) {
            sendResponse({ ok: false, error: String(error) });
        }
    });

    return true;
});
