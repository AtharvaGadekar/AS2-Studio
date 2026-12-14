const { createApp } = Vue;
createApp({
  data() {
    return { endpoint: document.querySelector('#app').dataset.endpoint, rules: [], events: [], selected: null, activeTab: 'activity', detailTab: 'request', requestBodyMode: 'decoded', headerModal: null, showRules: false, showRule: false, rulesEnabled: true, editingId: null, toast: '', files: [], draft: this.blankRule(), stream: null };
  },
  mounted() { this.refresh(); this.connectStream(); },
  beforeUnmount() { if (this.stream) this.stream.close(); },
  methods: {
    blankRule() { return { name: '', path: '/as2', method: 'POST', as2From: '', as2To: '', responseMode: 'mdn', status: 200, responseBody: '', receiverKeyId: '', receiverCertId: '', senderCertId: '', mdnKeyId: '', mdnCertId: '' }; },
    async refresh() { const [rules, events, files] = await Promise.all([fetch('/api/rules').then(r => r.json()), fetch('/api/events').then(r => r.json()), fetch('/api/files').then(r => r.json())]); this.rules = rules; this.events = events; this.files = files; if (!this.selected && events.length) this.selected = events[0]; },
    async refreshEvents() { const events = await fetch('/api/events').then(r => r.json()); this.events = events; this.notify('Activity refreshed'); },
    connectStream() { this.stream = new EventSource('/events'); this.stream.onmessage = (event) => { this.events = JSON.parse(event.data); if (this.selected) this.selected = this.events.find(item => item._id === this.selected._id) || this.selected; }; },
    openRule() { this.draft = this.blankRule(); this.editingId = null; this.showRule = true; },
    editRule(rule) { this.editingId = rule._id; this.draft = { ...this.blankRule(), ...rule }; this.showRule = true; },
    async saveRule() { const editing = Boolean(this.editingId); const response = await fetch(editing ? `/api/rules/${this.editingId}` : '/api/rules', { method: editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.draft) }); if (!response.ok) return this.notify('Could not save rule'); const rule = await response.json(); if (editing) this.rules = this.rules.map(item => item._id === rule._id ? rule : item); else this.rules.unshift(rule); this.showRule = false; this.notify(editing ? 'Rule updated' : 'Rule saved'); },
    async toggleRule(rule, enabled) { const response = await fetch(`/api/rules/${rule._id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...rule, enabled }) }); if (response.ok) Object.assign(rule, await response.json()); else this.notify('Could not update rule'); },
    async setRulesEnabled() { await Promise.all(this.rules.map(rule => fetch(`/api/rules/${rule._id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...rule, enabled: this.rulesEnabled }) }))); this.rules = await fetch('/api/rules').then(r => r.json()); },
    async duplicateRule(rule) { const copy = { ...rule, _id: undefined, name: `${rule.name} copy` }; const response = await fetch('/api/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(copy) }); if (response.ok) { this.rules.unshift(await response.json()); this.notify('Rule duplicated'); } },
    async deleteRule(rule) { if (!window.confirm(`Delete "${rule.name}"?`)) return; const response = await fetch(`/api/rules/${rule._id}`, { method: 'DELETE' }); if (response.ok) { this.rules = this.rules.filter(item => item._id !== rule._id); this.notify('Rule deleted'); } },
    selectEvent(event) { this.selected = this.selected && this.selected._id === event._id ? null : event; this.requestBodyMode = 'decoded'; },
    openHeaders(title, values) { this.headerModal = { title, values: values || {} }; },
    pretty(value) { return JSON.stringify(value || {}, null, 2); },
    formatTime(value) { return value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Just now'; },
    formatSize(bytes) { return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`; },
    async copyEndpoint() { await navigator.clipboard.writeText(this.endpoint); this.notify('Endpoint URL copied'); },
    async uploadFile(event, role) { const file = event.target.files[0]; if (!file) return; const form = new FormData(); form.append('file', file); form.append('role', role); const response = await fetch('/api/files', { method: 'POST', body: form }); const data = await response.json(); if (!response.ok) return this.notify(data.error || 'Upload failed'); this.files.unshift(data); this.notify(`${file.name} uploaded for ${role}`); event.target.value = ''; },
    notify(message) { this.toast = message; setTimeout(() => this.toast = '', 2400); }
  }
}).mount('#app');
