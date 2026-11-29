const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const sourceFiles = ['index.js', 'package.json', 'package-lock.json'];
const dataAssets = ['data/lang/fr.json', 'data/lang/en.json'];
function prepare(source, runtime, record) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(record.id) || !/^\d{15,22}$/.test(record.ownerId)) throw new Error('Identité de location invalide.');
    const instancesRoot = path.resolve(runtime, 'instances');
    const folder = path.resolve(instancesRoot, record.id);
    if (!folder.startsWith(`${instancesRoot}${path.sep}`)) throw new Error('Dossier de location invalide.');
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    // À chaque lancement, actualise le code géré sans toucher aux données de la location.
    for (const file of sourceFiles) {
        const from = path.join(source, file), to = path.join(folder, file);
        if (!fs.existsSync(from)) throw new Error(`Fichier source manquant : ${file}`);
        fs.copyFileSync(from, to);
    }
    for (const dir of ['commands', 'events', 'utils']) {
        const from = path.join(source, dir), to = path.join(folder, dir);
        if (!fs.existsSync(from)) throw new Error(`Dossier source manquant : ${dir}`);
        fs.rmSync(to, { recursive: true, force: true });
        fs.cpSync(from, to, { recursive: true, dereference: false });
    }
    const changelogTarget = path.join(folder, 'data/changelogs.json');
    fs.mkdirSync(path.dirname(changelogTarget), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(source, 'data/changelogs.json'), changelogTarget);
    // Les ressources manquantes sont restaurées, sans écraser les fichiers de langue personnalisés.
    for (const asset of dataAssets) {
        const target = path.join(folder, asset);
        if (!fs.existsSync(target)) {
            fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
            fs.copyFileSync(path.join(source, asset), target);
        }
    }
    fs.writeFileSync(path.join(folder, '.source-ready'), '1', { mode: 0o600 });
    const config = { token: '', defaultPrefix: '+', owners: [record.ownerId], supportInvite: 'https://discord.gg/KX5bGypTVh' };
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config, null, 2), { mode: 0o600 });
    return folder;
}
class Supervisor {
    constructor(store, source, runtime, notify, spawn = fork, now = Date.now, log = console.log) {
        Object.assign(this, { store, source, runtime, notify, spawn, now, log });
        this.children = new Map(); this.stopping = false; this.busy = false;
        this.removing = new Map(); this.updating = new Set(); this.appliedSourceVersion = null;
    }
    repairFailedInstances() {
        for (const record of Object.values(this.store.read())) {
            if (record.state !== 'failed' || !record.tokenCipher || record.expiresAt <= this.now() || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(record.id)) continue;
            const folder = path.join(this.runtime, 'instances', record.id);
            if (!fs.existsSync(path.join(folder, 'index.js')) || dataAssets.every(asset => fs.existsSync(path.join(folder, asset)))) continue;
            try {
                prepare(this.source, this.runtime, record);
                this.store.mutate(all => { Object.assign(all[record.id], { state: 'active', retries: 0 }); delete all[record.id].retryAt; });
                this.log(`✅ Bot client ${record.botId} : fichiers de langue restaurés, relance autorisée.`);
            } catch { this.log(`🔴 Bot client ${record.botId} : réparation des fichiers statiques impossible.`); }
        }
    }
    async stop(id) {
        const child = this.children.get(id);
        if (!child) return;
        await new Promise(resolve => {
            const timer = setTimeout(() => { child.kill('SIGKILL'); }, 5000);
            child.once('exit', () => { clearTimeout(timer); resolve(); });
            child.kill('SIGTERM');
        });
    }
    remove(id) {
        if (this.removing.has(id)) return this.removing.get(id);
        const record = this.store.read()[id];
        if (!record) return Promise.reject(new Error('Location introuvable ou déjà retirée.'));
        const task = (async () => {
            this.store.mutate(all => { all[id].state = 'removing'; });
            try { await this.stop(id); }
            catch (error) { this.store.mutate(all => { if (all[id]?.state === 'removing') all[id].state = record.state; }); throw error; }
            this.store.mutate(all => { delete all[id]; });
            this.log(`🔴 Location ${id.slice(0, 8)} : retirée, bot arrêté et token supprimé du gestionnaire.`);
            return record;
        })();
        this.removing.set(id, task);
        task.then(() => { this.removing.delete(id); }, () => { this.removing.delete(id); });
        return task;
    }
    launch(record) {
        const folder = prepare(this.source, this.runtime, record);
        const token = this.store.decrypt(record.tokenCipher);
        // Le processus client ne reçoit ni token gestionnaire ni secrets Google/Twitch du parent.
        const env = {};
        for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'LANG', 'TZ']) if (process.env[key]) env[key] = process.env[key];
        env.DISCORD_TOKEN = token;
        env.PROTECT_MANAGED_INSTANCE = '1';
        const child = this.spawn(path.join(folder, 'index.js'), [], { cwd: folder, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
        this.children.set(record.id, child);
        const label = `Bot client ${record.botId} • location ${record.id.slice(0, 8)}`;
        this.log(`🟠 ${label} : connexion en cours…`);
        let ready = false;
        child.on('message', message => {
            if (message?.type !== 'protect:ready') return;
            if (!ready) { ready = true; this.log(`🟢 ${label} : EN LIGNE sur Discord.`); }
            this.store.mutate(all => { if (all[record.id]?.state === 'active') Object.assign(all[record.id], { lastReadyAt: this.now(), retries: 0 }); });
        });
        const failed = () => {
            if (this.children.get(record.id) !== child) return;
            this.children.delete(record.id);
            if (this.updating.has(record.id)) {
                this.log(`🔄 ${label} : redémarrage pour appliquer la mise à jour du code.`);
                return;
            }
            const current = this.store.read()[record.id];
            this.log(`🔴 ${label} : HORS LIGNE (${this.stopping ? 'arrêt du gestionnaire' : current?.expiresAt <= this.now() ? 'location expirée' : 'processus arrêté'}).`);
            if (this.stopping) return;
            this.store.mutate(all => {
                const r = all[record.id];
                if (!r || r.state !== 'active' || r.expiresAt <= this.now()) return;
                r.retries = (r.retries || 0) + 1; r.retryAt = this.now() + 60000;
                if (r.retries >= 3) { r.state = 'failed'; this.log(`🔴 ${label} : relance suspendue après 3 échecs. Vérifie le token et les intents.`); }
            });
        };
        child.on('error', failed); child.on('exit', failed);
    }
    async syncInstances(commit) {
        let restarted = 0;
        for (const snapshot of Object.values(this.store.read())) {
            if (this.stopping) break;
            const record = this.store.read()[snapshot.id];
            if (!record || record.state !== 'active' || !record.tokenCipher || record.expiresAt <= this.now()) continue;
            if (this.children.has(record.id)) {
                this.updating.add(record.id);
                try { await this.stop(record.id); }
                catch (error) { this.log(`🔴 Bot client ${record.botId} : arrêt avant mise à jour impossible — ${error.message}`); }
                finally { this.updating.delete(record.id); }
            }
            const latest = this.store.read()[record.id];
            if (!latest || latest.state !== 'active' || latest.expiresAt <= this.now()) continue;
            try {
                this.store.mutate(all => { if (all[record.id]?.state === 'active') { all[record.id].retries = 0; delete all[record.id].retryAt; } });
                this.launch(latest);
                restarted++;
            } catch (error) {
                this.store.mutate(all => { if (all[record.id]?.state === 'active') { all[record.id].retries = 0; all[record.id].retryAt = this.now() + 60000; } });
                this.log(`🔴 Bot client ${record.botId} : synchronisation impossible — ${error.message}`);
            }
        }
        this.log(`✅ Code ${String(commit).slice(0, 7)} synchronisé : ${restarted} bot(s) personnel(s) relancé(s).`);
    }
    readSourceUpdate() {
        try {
            const request = JSON.parse(fs.readFileSync(path.join(this.runtime, 'source-update.json'), 'utf8'));
            return request && request.deferred !== true && /^[\da-f]{7,64}$/i.test(request.commit) ? request : null;
        } catch { return null; }
    }
    async tick() {
        if (this.busy || this.stopping) return;
        this.busy = true;
        const notices = [];
        try {
            const request = this.readSourceUpdate();
            if (request && request.commit !== this.appliedSourceVersion) {
                await this.syncInstances(request.commit);
                this.appliedSourceVersion = request.commit;
            }
            for (const snapshot of Object.values(this.store.read())) {
                if (this.stopping) break;
                const record = this.store.read()[snapshot.id];
                if (!record) continue;
                if (record.state === 'removing') continue;
                if (!record.tokenCipher) continue;
                if (record.expiresAt <= this.now()) {
                    this.store.mutate(all => { if (all[record.id]) all[record.id].state = 'expired'; });
                    await this.stop(record.id);
                    const latest = this.store.read()[record.id];
                    if (latest?.expiresAt > this.now()) continue;
                    if (latest && !latest.expiryNotified) {
                        this.store.mutate(all => { all[record.id].expiryNotified = true; });
                        notices.push(record);
                    }
                } else if (record.state === 'active' && !this.children.has(record.id) && (!record.retryAt || record.retryAt <= this.now())) {
                    try { this.launch(record); }
                    catch { this.store.mutate(all => { all[record.id].state = 'failed'; }); this.log(`🔴 Bot client ${record.botId} : HORS LIGNE — préparation du lancement impossible.`); }
                }
            }
        } finally { this.busy = false; }
        // Une panne des MP ne retarde pas le contrôle des autres échéances.
        await Promise.allSettled(notices.map(record => this.notify(record)));
    }
    async shutdown() { this.stopping = true; await Promise.all([...this.children.keys()].map(id => this.stop(id))); }
}
module.exports = { Supervisor, prepare };
