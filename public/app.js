// DOM Elements
const downloadForm = document.getElementById('download-form');
const videoUrlInput = document.getElementById('video-url');
const analyzeBtn = document.getElementById('analyze-btn');
const formatSelect = document.getElementById('format-select');
const downloadBtn = document.getElementById('download-btn');

const statusCard = document.getElementById('status-card');
const downloadStatus = document.getElementById('download-status');
const videoThumbnail = document.getElementById('video-thumbnail');
const videoTitle = document.getElementById('video-title');
const videoUploader = document.getElementById('video-uploader');
const videoDuration = document.getElementById('video-duration');

const progressSection = document.getElementById('progress-section');
const metricSpeed = document.getElementById('metric-speed');
const metricSize = document.getElementById('metric-size');
const metricEta = document.getElementById('metric-eta');
const progressBarFill = document.getElementById('progress-bar-fill');
const metricPercent = document.getElementById('metric-percent');

const downloadsList = document.getElementById('downloads-list');

// Modal Elements
const videoModal = document.getElementById('video-modal');
const modalVideoTitle = document.getElementById('modal-video-title');
const html5VideoPlayer = document.getElementById('html5-video-player');
const closeModal = document.getElementById('close-modal');

// Application State
let currentDownloadId = null;
let eventSource = null;

// Initialize
function init() {
  loadDownloadsHistory();
  setupSSE();
  setupEventListeners();
}

// Setup Event Listeners
function setupEventListeners() {
  // Analyze Video Button Click
  analyzeBtn.addEventListener('click', analyzeVideo);

  // Submit Download Form
  downloadForm.addEventListener('submit', startDownload);

  // Modal Close Button
  closeModal.addEventListener('click', closePlayerModal);
  
  // Close Modal on clicking backdrop
  videoModal.addEventListener('click', (e) => {
    if (e.target === videoModal) closePlayerModal();
  });
}

// API Base URL for Render Backend
const API_BASE = 'https://ytdownloader-yby3.onrender.com';

// Fetch Video Details prior to download
async function analyzeVideo() {
  const url = videoUrlInput.value.trim();
  if (!url) {
    alert('Please enter a valid YouTube URL first.');
    return;
  }

  analyzeBtn.disabled = true;
  analyzeBtn.textContent = 'Analyzing...';
  
  // Reset UI states
  downloadBtn.disabled = true;
  statusCard.classList.remove('hidden');
  progressSection.classList.add('hidden');
  
  videoThumbnail.src = '';
  videoTitle.textContent = 'Extracting metadata...';
  videoUploader.textContent = 'N/A';
  videoDuration.textContent = '0:00';
  downloadStatus.textContent = 'Connecting...';

  try {
    const res = await fetch(`${API_BASE}/api/info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });

    const data = await res.json();
    
    if (data.error) {
      alert(data.error);
      statusCard.classList.add('hidden');
      analyzeBtn.disabled = false;
      analyzeBtn.textContent = 'Analyze';
      return;
    }

    // Populate video metadata details
    videoTitle.textContent = data.title;
    videoThumbnail.src = data.thumbnail || 'placeholder.jpg';
    videoUploader.textContent = data.uploader || 'Unknown';
    videoDuration.textContent = data.duration;
    
    downloadStatus.textContent = 'Ready';
    
    // Unlock Download Button
    downloadBtn.disabled = false;
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = 'Analyze';
  } catch (err) {
    console.error('Metadata analysis error:', err);
    alert('Failed to analyze video. Make sure the backend server is running.');
    statusCard.classList.add('hidden');
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = 'Analyze';
  }
}

// Start Video Download Execution
async function startDownload(e) {
  e.preventDefault();
  const url = videoUrlInput.value.trim();
  const format = formatSelect.value;

  if (!url) return;

  // Lock UI Elements
  videoUrlInput.disabled = true;
  analyzeBtn.disabled = true;
  formatSelect.disabled = true;
  downloadBtn.disabled = true;

  // Setup Progress Section
  progressBarFill.style.width = '0%';
  metricPercent.textContent = '0%';
  metricSpeed.textContent = 'Starting...';
  metricSize.textContent = 'N/A';
  metricEta.textContent = 'N/A';
  
  progressSection.classList.remove('hidden');
  downloadStatus.textContent = 'Downloading...';

  try {
    const res = await fetch(`${API_BASE}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, format })
    });

    const data = await res.json();
    
    if (data.success) {
      currentDownloadId = data.downloadId;
    } else {
      alert(data.error || 'Failed to trigger download');
      resetUI();
    }
  } catch (err) {
    console.error('Download launch error:', err);
    alert('Connection error occurred.');
    resetUI();
  }
}

// Setup SSE listener for Real-time download progress updates
function setupSSE() {
  eventSource = new EventSource(`${API_BASE}/api/events`);

  eventSource.addEventListener('progress', (e) => {
    const data = JSON.parse(e.data);
    
    // Ignore events that don't match the active download
    if (data.downloadId !== currentDownloadId) return;

    if (data.status === 'downloading') {
      downloadStatus.textContent = 'Downloading...';
      progressBarFill.style.width = `${data.percent}%`;
      metricPercent.textContent = `${Math.round(data.percent)}%`;
      metricSpeed.textContent = data.speed;
      metricSize.textContent = data.size;
      metricEta.textContent = data.eta;
    } else if (data.status === 'processing') {
      downloadStatus.textContent = 'Converting/Processing...';
      progressBarFill.style.width = '99%';
      metricPercent.textContent = '99%';
      metricSpeed.textContent = 'Encoding audio/video streams...';
    } else if (data.status === 'completed') {
      downloadStatus.textContent = 'Completed!';
      progressBarFill.style.width = '100%';
      metricPercent.textContent = '100%';
      metricSpeed.textContent = 'Saved to downloads!';
      
      setTimeout(() => {
        statusCard.classList.add('hidden');
        resetUI();
        loadDownloadsHistory();
      }, 2000);
    } else if (data.status === 'failed') {
      downloadStatus.textContent = 'Failed';
      alert(data.error || 'An error occurred during download.');
      resetUI();
    }
  });

  eventSource.onerror = (err) => {
    console.error('SSE Error:', err);
  };
}

// Restore UI Input state
function resetUI() {
  videoUrlInput.disabled = false;
  analyzeBtn.disabled = false;
  formatSelect.disabled = false;
  downloadBtn.disabled = true; // Require analysis on new links
  currentDownloadId = null;
}

// Load List of Completed Downloads
async function loadDownloadsHistory() {
  try {
    const res = await fetch(`${API_BASE}/api/downloads`);
    const downloads = await res.json();
    
    downloadsList.innerHTML = '';
    
    if (downloads.length === 0) {
      downloadsList.innerHTML = '<li class="empty-list-message">No videos downloaded yet. Paste a link above to start!</li>';
      return;
    }

    downloads.forEach(file => {
      const li = document.createElement('li');
      const sizeStr = formatBytes(file.size);
      
      li.innerHTML = `
        <div class="file-info">
          <span class="file-title" title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</span>
          <span class="file-meta">${sizeStr} • ${new Date(file.createdAt).toLocaleDateString()}</span>
        </div>
        <div class="history-actions">
          <button class="btn btn-secondary btn-icon play-btn" data-url="${API_BASE}${file.url}" data-title="${file.filename}">▶ Play</button>
          <button class="btn btn-secondary btn-icon delete-btn" data-filename="${file.filename}">🗑️ Delete</button>
        </div>
      `;

      // Event handlers
      li.querySelector('.play-btn').addEventListener('click', (e) => {
        openPlayerModal(e.target.dataset.url, e.target.dataset.title);
      });

      li.querySelector('.delete-btn').addEventListener('click', (e) => {
        deleteFile(e.target.dataset.filename);
      });

      downloadsList.appendChild(li);
    });
  } catch (err) {
    console.error('Error fetching downloads history:', err);
  }
}

// Open HTML5 Video Playback Modal
function openPlayerModal(url, title) {
  modalVideoTitle.textContent = title;
  html5VideoPlayer.src = url;
  videoModal.classList.remove('hidden');
  html5VideoPlayer.play().catch(e => console.log('Auto-play blocked:', e));
}

// Close and stop HTML5 playback
function closePlayerModal() {
  videoModal.classList.add('hidden');
  html5VideoPlayer.pause();
  html5VideoPlayer.src = '';
}

// Delete media file
async function deleteFile(filename) {
  if (confirm(`Are you sure you want to delete "${filename}"?`)) {
    try {
      const res = await fetch(`${API_BASE}/api/downloads/${encodeURIComponent(filename)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data.success) {
        loadDownloadsHistory();
      } else {
        alert('Failed to delete file');
      }
    } catch (err) {
      console.error('Delete error:', err);
    }
  }
}

// Helper: Bytes formatter
function formatBytes(bytes, decimals = 1) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function escapeHtml(unsafe) {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Start app
init();
