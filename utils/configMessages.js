// Messages of a single configuration session. Published panels are never added here.
function create(...initial) {
    const messages = new Map();
    let closed = false;
    const track = message => {
        if (message?.id && typeof message.delete === 'function') {
            if (closed) void message.delete().catch(() => {});
            else messages.set(message.id, message);
        }
        return message;
    };
    initial.forEach(track);
    return {
        track,
        async clear() {
            closed = true;
            const pending = [...messages.values()];
            messages.clear();
            for (const message of pending) {
                try { await message.delete(); } catch { /* The message may already be gone or lack delete permission. */ }
            }
        }
    };
}

async function dismiss(interaction, fallback) {
    try { await interaction.deleteReply(); }
    catch { if (fallback) await interaction.editReply(fallback).catch(() => {}); }
}

module.exports = { create, dismiss };
