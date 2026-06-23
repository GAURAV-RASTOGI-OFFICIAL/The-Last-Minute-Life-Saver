// --- Configuration & State ---
let tasks = JSON.parse(localStorage.getItem('lifesaver_tasks')) || [
    { id: 1, title: 'Project Proposal Submission', deadline: new Date(Date.now() + 1000 * 60 * 134).toISOString(), priority: 'critical', completed: false },
    { id: 2, title: 'Electric Bill Payment', deadline: new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(), priority: 'high', completed: false },
    { id: 3, title: 'Weekly Groceries', deadline: new Date(Date.now() + 1000 * 60 * 60 * 48).toISOString(), priority: 'low', completed: false }
];

let habits = JSON.parse(localStorage.getItem('lifesaver_habits')) || [
    { title: 'Hydration', streak: [true, true, false, true, true, true, false] },
    { title: 'Meditation', streak: [false, false, true, true, true, false, false] }
];

let sessionToken = localStorage.getItem('lifesaver_token') || '';
let currentUser = null;
let isLoggedIn = false;

// --- Initialization ---
async function init() {
    hydrateResetTokenFromUrl();
    await restoreSession();
    setDynamicGreeting();
    renderTasks();
    renderCalendar();
    renderHabits();
    startUrgencyTimer();
    if (isLoggedIn) simulateAiThinking();
}

function setDynamicGreeting() {
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Good Morning' : hour < 18 ? 'Good Afternoon' : 'Good Evening';
    const welcomeText = document.getElementById('welcome-text');
    const firstName = currentUser && currentUser.name ? currentUser.name.split(' ')[0] : 'there';
    if(welcomeText) welcomeText.innerText = `${greet}, ${firstName}`;
}

// --- Auth ---
async function apiRequest(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;

    const response = await fetch(path, { ...options, headers });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
}

function setAuthMessage(message, type = '') {
    const el = document.getElementById('auth-message');
    if (!el) return;
    el.textContent = message || '';
    el.className = `auth-message ${type}`.trim();
}

function showAuthMode(mode) {
    document.querySelectorAll('.auth-form').forEach(form => form.classList.remove('active'));
    document.querySelectorAll('.auth-tab').forEach(tab => tab.classList.remove('active'));

    const form = document.getElementById(`${mode}-form`);
    if (form) form.classList.add('active');

    const tab = document.querySelector(`[data-auth-tab="${mode}"]`);
    if (tab) tab.classList.add('active');

    setAuthMessage('');
    if (window.lucide) lucide.createIcons();
}

function hydrateResetTokenFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('reset_token');
    if (!token) return;
    const input = document.getElementById('reset-token');
    if (input) input.value = token;
    showAuthMode('reset');
    window.history.replaceState({}, document.title, window.location.pathname);
}

async function restoreSession() {
    if (!sessionToken) return;
    try {
        const data = await apiRequest('/api/me');
        currentUser = data.user;
        isLoggedIn = true;
        showApp();
    } catch (error) {
        localStorage.removeItem('lifesaver_token');
        sessionToken = '';
        isLoggedIn = false;
    }
}

async function handleSignup(event) {
    event.preventDefault();
    setAuthMessage('Creating your account...', '');
    try {
        const data = await apiRequest('/api/signup', {
            method: 'POST',
            body: JSON.stringify({
                name: document.getElementById('signup-name').value,
                email: document.getElementById('signup-email').value,
                password: document.getElementById('signup-pass').value
            })
        });
        completeAuth(data);
    } catch (error) {
        setAuthMessage(error.message, 'error');
    }
}

async function handleLogin(event) {
    event.preventDefault();
    setAuthMessage('Checking credentials...', '');
    try {
        const data = await apiRequest('/api/login', {
            method: 'POST',
            body: JSON.stringify({
                email: document.getElementById('login-email').value,
                password: document.getElementById('login-pass').value
            })
        });
        completeAuth(data);
    } catch (error) {
        setAuthMessage(error.message, 'error');
    }
}

async function handleForgotPassword(event) {
    event.preventDefault();
    setAuthMessage('Requesting reset email...', '');
    try {
        const data = await apiRequest('/api/forgot-password', {
            method: 'POST',
            body: JSON.stringify({ email: document.getElementById('forgot-email').value })
        });
        const localHint = data.devResetUrl ? ` Local dev reset link: ${data.devResetUrl}` : '';
        setAuthMessage(`${data.message}${localHint}`, 'success');
    } catch (error) {
        setAuthMessage(error.message, 'error');
    }
}

async function handleResetPassword(event) {
    event.preventDefault();
    setAuthMessage('Updating password...', '');
    try {
        const data = await apiRequest('/api/reset-password', {
            method: 'POST',
            body: JSON.stringify({
                token: document.getElementById('reset-token').value,
                password: document.getElementById('reset-pass').value
            })
        });
        setAuthMessage(data.message, 'success');
        showAuthMode('login');
    } catch (error) {
        setAuthMessage(error.message, 'error');
    }
}

function completeAuth(data) {
    sessionToken = data.token;
    currentUser = data.user;
    isLoggedIn = true;
    localStorage.setItem('lifesaver_token', sessionToken);
    setDynamicGreeting();
    showApp();
    simulateAiThinking();
}

function showApp() {
    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('app-shell').style.display = 'grid';
    document.body.classList.remove('logged-out');
}

// --- View Navigation ---
function showView(viewId) {
    // Hide all
    document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('nav li').forEach(l => l.classList.remove('active'));

    // Show target
    document.getElementById(`view-${viewId}`).classList.add('active');
    
    // Set nav active - finding the li that has the onclick with this viewId
    const navItems = document.querySelectorAll('nav li');
    navItems.forEach(li => {
        if (li.getAttribute('onclick').includes(viewId)) {
            li.classList.add('active');
        }
    });

    if (window.lucide) lucide.createIcons();
}

// --- Task Management ---
function renderTasks() {
    const containers = [
        document.getElementById('urgent-tasks-container'),
        document.getElementById('all-tasks-container')
    ];
    
    containers.forEach(c => { if(c) c.innerHTML = ''; });

    const sortedTasks = [...tasks].sort((a, b) => new Date(a.deadline) - new Date(b.deadline));

    sortedTasks.forEach(task => {
        const timeDiff = new Date(task.deadline) - new Date();
        const isUrgent = timeDiff > 0 && timeDiff < 1000 * 60 * 60 * 4;

        const taskEl = createTaskElement(task, isUrgent);

        if (isUrgent && !task.completed && containers[0]) {
            containers[0].appendChild(taskEl.cloneNode(true));
        }
        if (containers[1]) {
            containers[1].appendChild(taskEl);
        }
    });

    updateDashboardStats();
    if (window.lucide) lucide.createIcons();
    saveToStorage();
}

function updateDashboardStats() {
    const total = tasks.length;
    const completed = tasks.filter(t => t.completed).length;
    
    // Completion Rate
    const rate = total > 0 ? Math.round((completed / total) * 100) : 0;
    const completionText = document.getElementById('completion-text');
    const completionBar = document.getElementById('completion-bar');
    if(completionText) completionText.innerText = `${rate}%`;
    if(completionBar) completionBar.style.width = `${rate}%`;

    // AI Reclaims (Simulated logic: 0.5hr for each completed task)
    const reclaims = document.getElementById('reclaims-text');
    if(reclaims) reclaims.innerText = `${(completed * 0.5).toFixed(1)} hrs`;

    // Next Deadline & Task Name
    const nextTask = tasks.filter(t => !t.completed).sort((a,b) => new Date(a.deadline) - new Date(b.deadline))[0];
    const nextTaskName = document.getElementById('next-task-name');
    const timer = document.getElementById('timer-display');

    if (nextTask) {
        if(nextTaskName) nextTaskName.innerText = nextTask.title;
        updateTimerDisplay(nextTask.deadline);
    } else {
        if(nextTaskName) nextTaskName.innerText = '-';
        if(timer) timer.innerText = 'None';
    }
}

function updateTimerDisplay(deadline) {
    const timer = document.getElementById('timer-display');
    if(!timer) return;
    const diff = new Date(deadline) - new Date();
    if (diff > 0) {
        const hours = Math.floor(diff / 3600000);
        const minutes = Math.floor((diff % 3600000) / 60000);
        timer.innerText = `${hours}h ${minutes}m`;
    } else {
        timer.innerText = "OVERDUE";
    }
}

function createTaskElement(task, isUrgent) {
    const div = document.createElement('div');
    div.className = `task-item ${isUrgent ? 'urgent' : ''} ${task.completed ? 'completed' : ''}`;
    div.innerHTML = `
        <div style="flex: 1;">
            <h4 style="margin:0; ${task.completed ? 'text-decoration: line-through; opacity: 0.5' : ''}">${task.title}</h4>
            <small style="color: var(--text-secondary)">Deadline: ${new Date(task.deadline).toLocaleString()}</small>
        </div>
        <div style="display: flex; gap: 10px; align-items: center;">
            <span class="priority-tag" style="font-size: 0.7rem; padding: 4px 8px; border-radius: 4px; background: ${getPriorityColor(task.priority)}">${task.priority.toUpperCase()}</span>
            <button onclick="toggleComplete(${task.id})" style="background: none; border: 1px solid var(--glass-border); padding: 5px 10px; cursor:pointer;">
                <i data-lucide="${task.completed ? 'rotate-ccw' : 'check'}"></i>
            </button>
            <button onclick="deleteTask(${task.id})" style="background: none; color: var(--accent-red); border: none; cursor:pointer;">
                <i data-lucide="trash-2"></i>
            </button>
        </div>
    `;
    return div;
}

function getPriorityColor(p) {
    switch(p) {
        case 'critical': return 'var(--accent-red)';
        case 'high': return 'var(--accent-purple)';
        case 'medium': return 'var(--accent-blue)';
        default: return '#555';
    }
}

function addTask(titleVal, deadlineVal, priorityVal) {
    const title = titleVal || document.getElementById('task-title').value;
    const deadline = deadlineVal || document.getElementById('task-deadline').value;
    const priority = priorityVal || document.getElementById('task-priority').value;

    if (!title || !deadline) return;

    const newTask = {
        id: Date.now(),
        title,
        deadline: new Date(deadline).toISOString(),
        priority,
        completed: false
    };

    tasks.push(newTask);
    toggleTaskModal(false);
    renderTasks();
    addAiMessage(`Task "${title}" synchronized with your Timeline.`);
}

function toggleComplete(id) {
    tasks = tasks.map(t => {
        if(t.id === id && !t.completed) {
            triggerConfetti();
            addAiMessage("Exceptional work! Your efficiency score has increased.");
        }
        return t.id === id ? {...t, completed: !t.completed} : t;
    });
    renderTasks();
}

function triggerConfetti() {
    const canvas = document.getElementById('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    let particles = [];
    for(let i=0; i<100; i++) {
        particles.push({
            x: Math.random() * canvas.width,
            y: canvas.height + 10,
            r: Math.random() * 6 + 2,
            d: Math.random() * 10 + 5,
            color: `hsl(${Math.random() * 360}, 70%, 60%)`,
            tilt: Math.random() * 10 - 5
        });
    }

    function draw() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        particles.forEach((p, i) => {
            ctx.beginPath();
            ctx.lineWidth = p.r;
            ctx.strokeStyle = p.color;
            ctx.moveTo(p.x + p.tilt + (p.r/2), p.y);
            ctx.lineTo(p.x + p.tilt, p.y + p.tilt + (p.r/2));
            ctx.stroke();
            
            p.y -= p.d;
            p.tilt += 0.1;
            if(p.y < -10) particles.splice(i, 1);
        });
        if(particles.length > 0) requestAnimationFrame(draw);
    }
    draw();
}

function deleteTask(id) {
    tasks = tasks.filter(t => t.id !== id);
    renderTasks();
}

function toggleTaskModal(show) {
    document.getElementById('task-modal').style.display = show ? 'flex' : 'none';
}

// --- Calendar & Habits ---
function renderCalendar() {
    const grid = document.getElementById('calendar-grid');
    if (!grid) return;
    grid.innerHTML = '';
    
    // Simple 30 day grid mock
    for(let i=1; i<=31; i++) {
        const day = document.createElement('div');
        day.className = 'calendar-day';
        day.innerHTML = `<span style="font-size:0.8rem; opacity:0.5">${i}</span>`;
        // Match tasks to days
        const tasksOnDay = tasks.filter(t => new Date(t.deadline).getDate() === i);
        tasksOnDay.forEach(t => {
            const dot = document.createElement('div');
            dot.style.cssText = `width:6px; height:6px; border-radius:50%; background:var(--accent-blue); margin-top:5px;`;
            day.appendChild(dot);
        });
        grid.appendChild(day);
    }
}

function renderHabits() {
    const container = document.getElementById('habits-container');
    if (!container) return;
    container.innerHTML = '';

    habits.forEach((habit, hIdx) => {
        const div = document.createElement('div');
        div.className = 'glass-card';
        div.style.marginBottom = '1rem';
        div.innerHTML = `<h4 style="margin-bottom:10px;">${habit.title}</h4>`;
        
        const row = document.createElement('div');
        row.className = 'habit-row';
        
        habit.streak.forEach((done, sIdx) => {
            const dot = document.createElement('div');
            dot.className = `habit-dot ${done ? 'filled' : ''}`;
            dot.onclick = () => {
                habit.streak[sIdx] = !habit.streak[sIdx];
                saveToStorage();
                renderHabits();
            };
            row.appendChild(dot);
        });
        
        div.appendChild(row);
        container.appendChild(div);
    });
}

// --- AI Assistant & Voice ---
function toggleAiAssistant() {
    const assistant = document.getElementById('ai-assistant');
    const icon = document.getElementById('ai-toggle-icon');
    assistant.classList.toggle('minimized');
    icon.setAttribute('data-lucide', assistant.classList.contains('minimized') ? 'chevron-up' : 'chevron-down');
    if (window.lucide) lucide.createIcons();
}

function startVoiceCommand() {
    const status = document.getElementById('voice-status');
    const icon = document.getElementById('voice-icon');
    
    if (!('webkitSpeechRecognition' in window)) {
        addAiMessage("Voice recognition is not supported in this browser.");
        return;
    }

    const recognition = new webkitSpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = false;

    status.style.display = 'block';
    icon.style.color = 'var(--accent-red)';

    recognition.onresult = (event) => {
        const command = event.results[0][0].transcript.toLowerCase();
        addAiMessage(`Voice Analysis: "${command}"`);
        handleVoiceCommand(command);
    };

    recognition.onend = () => {
        status.style.display = 'none';
        icon.style.color = 'var(--accent-blue)';
    };

    recognition.start();
}

function handleVoiceCommand(cmd) {
    if (cmd.includes('add task')) {
        const title = cmd.replace('add task', '').trim();
        // Mock deadline for tomorrow
        const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
        addTask(title, tomorrow, 'medium');
    } else if (cmd.includes('open calendar')) {
        showView('calendar');
    } else if (cmd.includes('close assistant')) {
        toggleAiAssistant();
    }
}

function addAiMessage(text) {
    const div = document.createElement('div');
    div.className = 'ai-msg';
    div.innerText = text;
    const log = document.getElementById('ai-chat-log');
    if(log) {
        log.appendChild(div);
        log.scrollTop = log.scrollHeight;
    }
}

function saveToStorage() {
    localStorage.setItem('lifesaver_tasks', JSON.stringify(tasks));
    localStorage.setItem('lifesaver_habits', JSON.stringify(habits));
}

function startUrgencyTimer() {
    setInterval(() => {
        updateDashboardStats();
    }, 60000);
}

function simulateAiThinking() {
    setTimeout(() => {
        addAiMessage("Security sequence complete. Welcome to your personal command center.");
    }, 2000);
}

window.showAuthMode = showAuthMode;
window.handleSignup = handleSignup;
window.handleLogin = handleLogin;
window.handleForgotPassword = handleForgotPassword;
window.handleResetPassword = handleResetPassword;

window.onload = init;



