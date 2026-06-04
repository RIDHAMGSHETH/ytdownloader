const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 4000;

// Enable CORS so the Hostinger frontend can query this server
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  next();
});

const DOWNLOADS_DIR = path.join(__dirname, 'public', 'downloads');

// Dynamic yt-dlp resolver (Linux binary downloaded automatically or built-in, otherwise falls back to local binary)
let YTDLP_PATH = path.join(__dirname, 'yt-dlp'); 
if (process.platform === 'win32') {
  YTDLP_PATH = path.join(__dirname, '..', 'yt-dlp.exe');
}

if (!fs.existsSync(DOWNLOADS_DIR)) {
  fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Active downloads tracking
let activeDownloads = {};

// SSE Client list
let sseClients = [];

// Debug Endpoint
app.post('/api/debug', (req, res) => {
  const { command, args } = req.body;
  if (!command) return res.status(400).json({ error: 'Command is required' });
  try {
    const proc = spawn(command, args || []);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => stdout += d.toString());
    proc.stderr.on('data', (d) => stderr += d.toString());
    proc.on('close', (code) => {
      res.json({ code, stdout, stderr });
    });
    proc.on('error', (err) => {
      res.json({ error: err.message, stdout, stderr });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// SSE Connection Endpoint
app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Origin, X-Requested-With, Content-Type, Accept'
  });
  res.write('\n');

  const clientId = Date.now();
  const newClient = { id: clientId, res };
  sseClients.push(newClient);

  req.on('close', () => {
    sseClients = sseClients.filter(c => c.id !== clientId);
  });
});

// Broadcast progress updates
function broadcastProgress(data) {
  sseClients.forEach(client => {
    client.res.write(`event: progress\n`);
    client.res.write(`data: ${JSON.stringify(data)}\n\n`);
  });
}

// Fetch list of downloaded files
app.get('/api/downloads', (req, res) => {
  try {
    const files = fs.readdirSync(DOWNLOADS_DIR);
    const fileList = files
      .filter(file => !file.startsWith('.'))
      .map(file => {
        const filePath = path.join(DOWNLOADS_DIR, file);
        const stats = fs.statSync(filePath);
        return {
          filename: file,
          size: stats.size,
          createdAt: stats.birthtime,
          url: `/downloads/${encodeURIComponent(file)}`
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    
    res.json(fileList);
  } catch (err) {
    res.status(500).json({ error: 'Failed to retrieve downloads' });
  }
});

// Get Video Details (Title & Thumbnail) before starting download
app.post('/api/info', (req, res) => {
  const { url } = req.body;
  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }

  // Get info using yt-dlp
  const args = ['--dump-json', '--no-playlist', url];
  const proc = spawn(YTDLP_PATH, args);

  let output = '';
  let errorOutput = '';

  proc.stdout.on('data', (data) => {
    output += data.toString();
  });

  proc.stderr.on('data', (data) => {
    errorOutput += data.toString();
  });

  proc.on('error', (err) => {
    console.error('yt-dlp spawn error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: `Failed to start metadata extractor: ${err.message}` });
    }
  });

  proc.on('close', (code) => {
    if (code !== 0) {
      console.error('yt-dlp info error:', errorOutput);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to extract video information. Verify the link is valid.' });
      }
      return;
    }

    try {
      const json = JSON.parse(output);
      res.json({
        title: json.title,
        thumbnail: json.thumbnail,
        duration: formatDuration(json.duration),
        uploader: json.uploader,
        webpage_url: json.webpage_url
      });
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to parse video info' });
      }
    }
  });
});

// Trigger Download
app.post('/api/download', (req, res) => {
  const { url, format } = req.body;
  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }

  const downloadId = Date.now().toString();
  const isAudioOnly = format === 'mp3';

  // Build yt-dlp arguments
  // -o output template. Note: output is directed to our public downloads directory
  const outputTemplate = path.join(DOWNLOADS_DIR, '%(title)s.%(ext)s');
  
  let args = [];
  if (isAudioOnly) {
    // Extract audio, highest quality, convert to MP3
    args = [
      '-x',
      '--audio-format', 'mp3',
      '--audio-quality', '0',
      '-o', outputTemplate,
      '--no-playlist',
      url
    ];
  } else {
    // Download video. If format is specified e.g. "1080", "720", select appropriate format
    let formatFilter = 'bestvideo+bestaudio/best';
    if (format === '1080') formatFilter = 'bestvideo[height<=1080]+bestaudio/best[height<=1080]';
    if (format === '720') formatFilter = 'bestvideo[height<=720]+bestaudio/best[height<=720]';
    if (format === '480') formatFilter = 'bestvideo[height<=480]+bestaudio/best[height<=480]';

    args = [
      '-f', formatFilter,
      '--merge-output-format', 'mp4',
      '-o', outputTemplate,
      '--no-playlist',
      url
    ];
  }

  console.log(`Starting download command: ${YTDLP_PATH} ${args.join(' ')}`);

  const proc = spawn(YTDLP_PATH, args);

  activeDownloads[downloadId] = {
    id: downloadId,
    url,
    process: proc,
    progress: 0,
    speed: 'N/A',
    eta: 'N/A',
    size: 'N/A',
    status: 'starting'
  };

  res.json({ success: true, downloadId });

  // Monitor progress
  proc.stdout.on('data', (data) => {
    const line = data.toString();
    
    // yt-dlp progress output pattern: [download]  12.3% of 45.67MiB at  1.23MiB/s ETA 00:30
    const progressRegex = /\[download\]\s+([\d.]+)%\s+of\s+([\d.]+\w+)\s+at\s+([\d.]+\w+\/s)\s+ETA\s+([\d:]+)/i;
    const match = line.match(progressRegex);

    if (match) {
      const percent = parseFloat(match[1]);
      const size = match[2];
      const speed = match[3];
      const eta = match[4];

      activeDownloads[downloadId].progress = percent;
      activeDownloads[downloadId].size = size;
      activeDownloads[downloadId].speed = speed;
      activeDownloads[downloadId].eta = eta;
      activeDownloads[downloadId].status = 'downloading';

      broadcastProgress({
        downloadId,
        percent,
        size,
        speed,
        eta,
        status: 'downloading'
      });
    } else if (line.includes('[merger]') || line.includes('[ExtractAudio]')) {
      activeDownloads[downloadId].status = 'processing';
      broadcastProgress({
        downloadId,
        status: 'processing',
        percent: 99
      });
    }
  });

  proc.stderr.on('data', (data) => {
    console.error(`[yt-dlp error] ${data.toString()}`);
  });

  proc.on('error', (err) => {
    console.error(`Download ${downloadId} spawn error:`, err);
    broadcastProgress({
      downloadId,
      status: 'failed',
      error: `Failed to start downloader: ${err.message}`
    });
  });

  proc.on('close', (code) => {
    if (code === 0) {
      console.log(`Download ${downloadId} completed successfully.`);
      activeDownloads[downloadId].status = 'completed';
      activeDownloads[downloadId].progress = 100;
      
      broadcastProgress({
        downloadId,
        status: 'completed',
        percent: 100
      });
    } else {
      console.error(`Download ${downloadId} failed with exit code ${code}.`);
      activeDownloads[downloadId].status = 'failed';
      
      broadcastProgress({
        downloadId,
        status: 'failed',
        error: 'Download failed. Check server logs or try a different quality/format.'
      });
    }
    
    delete activeDownloads[downloadId];
  });
});

// Delete a download
app.delete('/api/downloads/:filename', (req, res) => {
  const { filename } = req.params;
  const filePath = path.join(DOWNLOADS_DIR, filename);

  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to delete file' });
    }
  } else {
    res.status(404).json({ error: 'File not found' });
  }
});

// Helper: Format duration in seconds to hh:mm:ss or mm:ss
function formatDuration(seconds) {
  if (!seconds) return 'N/A';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

app.listen(PORT, () => {
  console.log('\n==========================================');
  console.log(' YouTube Downloader Server running!');
  console.log(' Access URL: http://localhost:' + PORT);
  console.log('==========================================\n');
});
