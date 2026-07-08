/* ============================================================
   MK-TRADES ULTRA - DASHBOARD JS
   Professional Trading Terminal - REST + SSE
   ============================================================ */

// ---------- CONFIGURATION ----------
const CONFIG = {
    serverUrl: 'http://localhost:5000',
    defaultPairs: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT', 'DOTUSDT', 'AVAXUSDT'],
    exchanges: ['binance', 'kucoin', 'bybit', 'coingecko'],
    refreshInterval: 500,
    maxReconnectAttempts: 5,
};

// ---------- STATE ----------
const State = {
    prices: {},
    activePairs: [...CONFIG.defaultPairs],
    selectedExchange: 'all',
    favorites: JSON.parse(localStorage.getItem('mkFavorites') || '[]'),
    errorCount: 0,
    isFirstLoad: true,
    startTime: Date.now(),
    previousPrices: {},
    updateCount: 0,
    latencyHistory: [],
    avgLatency: 0,
    wsConnected: false,
    reconnectAttempts: 0,
};

// ---------- DOM REFS ----------
const DOM = {};

function cacheDomElements() {
    DOM.tableBody = document.getElementById('tableBody');
    DOM.watchlist = document.getElementById('watchlist');
    DOM.watchlistCount = document.getElementById('watchlistCount');
    DOM.tickerTape = document.getElementById('tickerTape');
    DOM.marketStats = document.getElementById('marketStats');
    DOM.lastUpdate = document.getElementById('lastUpdate');
    DOM.topTime = document.getElementById('topTime');
    DOM.refreshBtn = document.getElementById('refreshBtn');
    DOM.addPairBtn = document.getElementById('addPairBtn');
    DOM.exchangeFilter = document.getElementById('exchangeFilter');
    DOM.searchPair = document.getElementById('searchPair');
    DOM.statusDot = document.getElementById('statusDot');
    DOM.statusText = document.getElementById('statusText');
    DOM.topStatusDot = document.getElementById('topStatusDot');
    DOM.topStatusText = document.getElementById('topStatusText');
    DOM.topPairs = document.getElementById('topPairs');
    DOM.pairCount = document.getElementById('pairCount');
    DOM.dataPoints = document.getElementById('dataPoints');
    DOM.errorCount = document.getElementById('errorCount');
    DOM.latencyDisplay = document.getElementById('latencyDisplay');
    DOM.latencyBadge = document.getElementById('latencyBadge');
    DOM.connectionBadge = document.getElementById('connectionBadge');
    DOM.dbStatus = document.getElementById('dbStatus');
    DOM.uptime = document.getElementById('uptime');
    DOM.updateIndicator = document.getElementById('updateIndicator');
    DOM.marketStatus = document.getElementById('marketStatus');
}

// ---------- UTILITY FUNCTIONS ----------
function getExchangeIcon(exchange) {
    const icons = {
        binance: 'bitcoin',
        kucoin: 'exchange-alt',
        bybit: 'chart-line',
        coingecko: 'coin'
    };
    return icons[exchange] || 'circle';
}

function formatVolume(volume) {
    if (!volume || volume === 0) return 'N/A';
    if (volume >= 1e9) return `$${(volume / 1e9).toFixed(2)}B`;
    if (volume >= 1e6) return `$${(volume / 1e6).toFixed(2)}M`;
    if (volume >= 1e3) return `$${(volume / 1e3).toFixed(2)}K`;
    return `$${volume.toFixed(2)}`;
}

function updateLastUpdate() {
    const now = new Date();
    const time = now.toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
    DOM.lastUpdate.textContent = time;
    DOM.topTime.textContent = time;
}

function updateUptime() {
    const uptime = Date.now() - State.startTime;
    const hours = String(Math.floor(uptime / 3600000)).padStart(2, '0');
    const minutes = String(Math.floor((uptime % 3600000) / 60000)).padStart(2, '0');
    const seconds = String(Math.floor((uptime % 60000) / 1000)).padStart(2, '0');
    DOM.uptime.textContent = `${hours}:${minutes}:${seconds}`;
}

function updateLatencyDisplay(latency) {
    State.latencyHistory.push(latency);
    if (State.latencyHistory.length > 50) {
        State.latencyHistory.shift();
    }
    const avg = Math.round(State.latencyHistory.reduce((a, b) => a + b, 0) / State.latencyHistory.length);

    DOM.latencyDisplay.textContent = `${avg}ms`;
    DOM.latencyBadge.textContent = avg < 50 ? '<1ms' : avg < 100 ? '~50ms' : avg < 200 ? '~100ms' : '>200ms';

    const cls = avg < 50 ? '' : avg < 100 ? 'high' : 'critical';
    DOM.latencyDisplay.className = `latency-display ${cls}`;
    DOM.latencyBadge.className = `status-badge ${cls}`;
}

function showToast(message, type = 'info', duration = 3000) {
    const toast = document.createElement('div');
    const colors = {
        success: 'var(--accent-green)',
        error: 'var(--accent-red)',
        info: 'var(--accent-blue)'
    };
    toast.style.cssText = `
        position: fixed;
        bottom: 40px;
        right: 20px;
        padding: 12px 20px;
        background: var(--bg-panel);
        border: 1px solid var(--border-color);
        border-left: 4px solid ${colors[type] || colors.info};
        color: var(--text-primary);
        border-radius: 8px;
        font-size: 13px;
        font-weight: 500;
        z-index: 9999;
        box-shadow: 0 8px 32px rgba(0,0,0,0.4);
        animation: slideUp 0.3s ease;
        max-width: 400px;
        backdrop-filter: blur(10px);
    `;
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(100%)';
        toast.style.transition = 'all 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, duration);
}

// ---------- API FUNCTIONS ----------
async function fetchPricesREST(pairs) {
    const startTime = performance.now();
    const url = `${CONFIG.serverUrl}/api/prices?pairs=${pairs.join(',')}`;

    const response = await fetch(url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data.success) throw new Error(data.error || 'API error');

    const latency = Math.round(performance.now() - startTime);
    updateLatencyDisplay(latency);

    return data.data;
}

// ---------- SSE CONNECTION ----------
let eventSource = null;
let restInterval = null;
let useSSE = true;

function connectSSE() {
    if (eventSource) {
        eventSource.close();
    }

    console.log('🔌 Connecting to SSE...');
    updateConnectionStatus('connecting');

    try {
        eventSource = new EventSource(`${CONFIG.serverUrl}/api/stream`);

        eventSource.onopen = () => {
            console.log('✅ SSE connected!');
            State.reconnectAttempts = 0;
            useSSE = true;
            updateConnectionStatus('connected');
            showToast('SSE Connected! 🚀', 'success', 2000);
        };

        eventSource.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.data) {
                    handlePriceUpdate(data.data);
                }
                if (data.timestamp) {
                    updateLastUpdate();
                }
            } catch (e) {
                console.error('SSE parse error:', e);
            }
        };

        eventSource.onerror = (error) => {
            console.error('SSE error:', error);
            State.reconnectAttempts++;

            if (State.reconnectAttempts > CONFIG.maxReconnectAttempts) {
                useSSE = false;
                updateConnectionStatus('fallback');
                if (eventSource) {
                    eventSource.close();
                    eventSource = null;
                }
                startRESTPolling();
                showToast('SSE failed. Using REST polling.', 'error');
            } else {
                updateConnectionStatus('error');
                const delay = Math.min(1000 * Math.pow(2, State.reconnectAttempts), 30000);
                setTimeout(connectSSE, delay);
            }
        };
    } catch (e) {
        console.error('SSE connection error:', e);
        useSSE = false;
        startRESTPolling();
    }
}

function startRESTPolling() {
    console.log('🔄 Using REST polling fallback...');
    updateConnectionStatus('fallback');

    if (restInterval) clearInterval(restInterval);

    fetchPricesREST(State.activePairs).then(data => {
        if (data) handlePriceUpdate(data);
    }).catch(console.error);

    restInterval = setInterval(async () => {
        try {
            const data = await fetchPricesREST(State.activePairs);
            if (data) handlePriceUpdate(data);
        } catch (error) {
            console.error('REST polling error:', error);
            State.errorCount++;
            DOM.errorCount.textContent = State.errorCount;
        }
    }, CONFIG.refreshInterval);
}

// ---------- CONNECTION STATUS ----------
function updateConnectionStatus(status) {
    const isConnected = status === 'connected';
    const isConnecting = status === 'connecting';
    const isError = status === 'error' || status === 'fallback';

    DOM.topStatusDot.className = `status-dot ${isConnected ? '' : isError ? 'error' : 'loading'}`;
    DOM.topStatusText.textContent = isConnected ? 'LIVE' : isConnecting ? 'CONNECTING' : isError && status === 'fallback' ? 'REST' : 'ERROR';
    DOM.statusDot.className = `dot ${isConnected ? 'green' : isError ? 'red' : 'yellow'}`;
    DOM.statusText.textContent = isConnected ? 'Connected' : isConnecting ? 'Connecting...' : isError && status === 'fallback' ? 'REST Mode' : 'Disconnected';

    DOM.connectionBadge.innerHTML = `
        <i class="fas fa-circle" style="font-size:6px;color:${isConnected ? 'var(--accent-green)' : isConnecting ? 'var(--accent-yellow)' : 'var(--accent-red)'};"></i>
        ${isConnected ? 'SSE' : isConnecting ? 'Connecting' : status === 'fallback' ? 'REST' : 'Offline'}
    `;
    DOM.connectionBadge.className = `status-badge ${isError ? 'error' : ''}`;
    DOM.dbStatus.textContent = isConnected ? 'OK' : isError && status === 'fallback' ? 'REST' : 'ERROR';
    DOM.dbStatus.style.color = isConnected ? 'var(--accent-green)' : isError && status === 'fallback' ? 'var(--accent-yellow)' : 'var(--accent-red)';
    DOM.marketStatus.textContent = isConnected ? 'LIVE' : isConnecting ? 'CONNECTING' : 'OFFLINE';
    DOM.marketStatus.className = `badge ${isConnected ? 'green pulse' : ''}`;
}

// ---------- PRICE UPDATE HANDLER ----------
function handlePriceUpdate(newPrices) {
    if (!newPrices || Object.keys(newPrices).length === 0) return;

    if (State.isFirstLoad) {
        State.prices = newPrices;
        renderWatchlist(newPrices);
        renderTicker(newPrices);
        renderTable(newPrices);
        renderMarketStats(newPrices);
        State.isFirstLoad = false;
    } else {
        State.prices = newPrices;
        updatePricesOnly(newPrices);
    }

    State.updateCount++;
    updateUptime();
}

// ---------- RENDER FUNCTIONS ----------
function renderWatchlist(prices) {
    const container = DOM.watchlist;
    container.innerHTML = '';

    if (!prices || Object.keys(prices).length === 0) {
        container.innerHTML = `
            <div style="padding:20px;text-align:center;color:var(--text-muted);font-size:11px;">
                <i class="fas fa-inbox" style="font-size:20px;display:block;margin-bottom:8px;"></i>
                No data available
            </div>
        `;
        DOM.watchlistCount.textContent = '0';
        return;
    }

    const sortedPairs = State.activePairs.filter(p => prices[p]);
    DOM.watchlistCount.textContent = sortedPairs.length;

    sortedPairs.forEach(pair => {
        const pairData = prices[pair];
        if (!pairData) return;

        const exchanges = Object.keys(pairData);
        if (exchanges.length === 0) return;

        const firstEx = exchanges[0];
        const data = pairData[firstEx];
        const isFavorite = State.favorites.includes(pair);
        const priceChange = data.change_24h || 0;

        const item = document.createElement('div');
        item.className = `watchlist-item ${isFavorite ? 'active' : ''}`;
        item.dataset.pair = pair;
        item.innerHTML = `
            <div class="pair-info">
                <span class="pair-symbol">${pair.replace('USDT', '/USDT')}</span>
                <span class="pair-name">${firstEx}</span>
            </div>
            <div>
                <div class="pair-price ${priceChange >= 0 ? 'up' : 'down'}">
                    $${data.price.toFixed(2)}
                </div>
                <div class="pair-change ${priceChange >= 0 ? 'up' : 'down'}">
                    ${priceChange >= 0 ? '+' : ''}${priceChange.toFixed(2)}%
                </div>
            </div>
        `;
        container.appendChild(item);
    });
}

function renderTicker(prices) {
    const container = DOM.tickerTape;
    let html = '';

    if (!prices || Object.keys(prices).length === 0) {
        container.innerHTML = '<span style="color:var(--text-muted);">Loading market data...</span>';
        return;
    }

    const sortedPairs = State.activePairs.filter(p => prices[p]);
    sortedPairs.forEach(pair => {
        const pairData = prices[pair];
        if (!pairData) return;

        const exchanges = Object.keys(pairData);
        if (exchanges.length === 0) return;

        const firstEx = exchanges[0];
        const data = pairData[firstEx];
        const change = data.change_24h || 0;

        html += `
            <span class="ticker-item">
                <span class="symbol">${pair.replace('USDT', '/USDT')}</span>
                <span class="price" data-pair="${pair}">$${data.price.toFixed(2)}</span>
                <span class="change ${change >= 0 ? 'up' : 'down'}">
                    ${change >= 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(2)}%
                </span>
            </span>
        `;
    });

    container.innerHTML = html;
}

function renderTable(prices) {
    const tbody = DOM.tableBody;
    tbody.innerHTML = '';

    if (!prices || Object.keys(prices).length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" style="text-align:center;padding:40px;color:var(--text-muted);">
                    <i class="fas fa-database" style="font-size:28px;display:block;margin-bottom:12px;"></i>
                    No market data available
                </td>
            </tr>
        `;
        return;
    }

    let totalPoints = 0;
    const sortedPairs = State.activePairs.filter(p => prices[p]);

    sortedPairs.forEach(pair => {
        const pairData = prices[pair];
        if (!pairData) return;

        let exchanges = Object.keys(pairData);
        if (State.selectedExchange !== 'all') {
            exchanges = exchanges.filter(ex => ex === State.selectedExchange);
        }

        if (exchanges.length === 0) return;

        exchanges.forEach((exchange, index) => {
            const data = pairData[exchange];
            if (!data) return;

            totalPoints++;
            const change = data.change_24h || 0;
            const row = document.createElement('tr');
            row.dataset.pair = pair;
            row.dataset.exchange = exchange;

            if (index === 0) {
                const pairCell = document.createElement('td');
                pairCell.className = 'col-pair';
                pairCell.rowSpan = exchanges.length;
                pairCell.innerHTML = `
                    <div>
                        <span style="font-weight:700;font-size:14px;">${pair.replace('USDT', '/USDT')}</span>
                        <span style="font-size:9px;color:var(--text-muted);display:block;font-weight:400;">
                            ${exchanges.length} exchanges
                        </span>
                    </div>
                `;
                row.appendChild(pairCell);
            }

            const exCell = document.createElement('td');
            const exName = exchange.charAt(0).toUpperCase() + exchange.slice(1);
            exCell.innerHTML = `
                <span class="exchange-badge ${exchange}">
                    <i class="fas fa-${getExchangeIcon(exchange)}"></i> ${exName}
                </span>
            `;
            row.appendChild(exCell);

            const priceCell = document.createElement('td');
            priceCell.style.textAlign = 'right';
            priceCell.innerHTML = `
                <span class="price-number ${change >= 0 ? 'up' : 'down'}" data-price="${data.price}">
                    $${data.price.toFixed(2)}
                </span>
            `;
            row.appendChild(priceCell);

            const changeCell = document.createElement('td');
            changeCell.style.textAlign = 'right';
            changeCell.innerHTML = `
                <span class="change-badge ${change >= 0 ? 'positive' : 'negative'}">
                    ${change >= 0 ? '+' : ''}${change.toFixed(2)}%
                </span>
            `;
            row.appendChild(changeCell);

            const volCell = document.createElement('td');
            volCell.style.textAlign = 'right';
            volCell.style.color = 'var(--text-secondary)';
            volCell.style.fontSize = '12px';
            volCell.style.fontWeight = '500';
            volCell.textContent = formatVolume(data.volume_24h);
            row.appendChild(volCell);

            const actionCell = document.createElement('td');
            actionCell.className = 'col-actions';
            actionCell.style.textAlign = 'center';
            actionCell.innerHTML = `
                <button class="btn-icon" onclick="showDetails('${pair}')" title="Details">
                    <i class="fas fa-info-circle"></i>
                </button>
                <button class="btn-icon" onclick="openTrade('${pair}')" title="Trade">
                    <i class="fas fa-external-link-alt"></i>
                </button>
            `;
            row.appendChild(actionCell);

            tbody.appendChild(row);
        });
    });

    DOM.pairCount.textContent = sortedPairs.length;
    DOM.topPairs.textContent = sortedPairs.length;
    DOM.dataPoints.textContent = totalPoints;
}

function renderMarketStats(prices) {
    const container = DOM.marketStats;

    if (!prices || Object.keys(prices).length === 0) {
        container.innerHTML = `
            <div style="text-align:center;padding:20px;color:var(--text-muted);font-size:12px;">
                <i class="fas fa-chart-simple" style="font-size:24px;display:block;margin-bottom:8px;"></i>
                No market data
            </div>
        `;
        return;
    }

    let totalVolume = 0;
    let totalChange = 0;
    let count = 0;
    let bestPrice = 0;
    let worstPrice = Infinity;
    let upCount = 0;
    let downCount = 0;

    Object.keys(prices).forEach(pair => {
        const pairData = prices[pair];
        Object.keys(pairData).forEach(ex => {
            const data = pairData[ex];
            if (data && data.price > 0) {
                totalVolume += data.volume_24h || 0;
                const change = data.change_24h || 0;
                totalChange += change;
                count++;
                if (change > 0) upCount++;
                else if (change < 0) downCount++;
                if (data.price > bestPrice) bestPrice = data.price;
                if (data.price < worstPrice) worstPrice = data.price;
            }
        });
    });

    const avgChange = count > 0 ? totalChange / count : 0;
    const marketBias = upCount > downCount ? 'Bullish' : downCount > upCount ? 'Bearish' : 'Neutral';
    const biasColor = marketBias === 'Bullish' ? 'var(--accent-green)' :
        marketBias === 'Bearish' ? 'var(--accent-red)' : 'var(--accent-yellow)';

    container.innerHTML = `
        <div style="margin-bottom:12px;">
            <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">
                Market Sentiment
            </div>
            <div style="font-size:18px;font-weight:700;color:${biasColor};">
                ${marketBias}
                <span style="font-size:12px;font-weight:400;color:var(--text-muted);margin-left:8px;">
                    ${upCount}↑ / ${downCount}↓
                </span>
            </div>
        </div>

        <div class="stat-row">
            <span class="label">Total Volume</span>
            <span class="value">${formatVolume(totalVolume)}</span>
        </div>
        <div class="stat-row">
            <span class="label">Avg 24h Change</span>
            <span class="value ${avgChange >= 0 ? 'up' : 'down'}">
                ${avgChange >= 0 ? '+' : ''}${avgChange.toFixed(2)}%
            </span>
        </div>
        <div class="stat-row">
            <span class="label">Highest Price</span>
            <span class="value up">$${bestPrice.toFixed(2)}</span>
        </div>
        <div class="stat-row">
            <span class="label">Lowest Price</span>
            <span class="value down">$${worstPrice === Infinity ? 'N/A' : worstPrice.toFixed(2)}</span>
        </div>
        <div class="stat-row">
            <span class="label">Active Pairs</span>
            <span class="value">${State.activePairs.length}</span>
        </div>

        <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border-color);">
            <div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">
                Market Heatmap
            </div>
            <div class="market-heatmap">
                ${State.activePairs.slice(0, 8).map(pair => {
                    const data = prices[pair];
                    if (!data) return `<div class="heatmap-cell neutral">${pair.slice(0, 3)}</div>`;
                    const ex = Object.keys(data)[0];
                    if (!ex) return `<div class="heatmap-cell neutral">${pair.slice(0, 3)}</div>`;
                    const change = data[ex]?.change_24h || 0;
                    const cls = change > 0.5 ? 'positive' : change < -0.5 ? 'negative' : 'neutral';
                    return `<div class="heatmap-cell ${cls}">${pair.slice(0, 3)}</div>`;
                }).join('')}
            </div>
        </div>
    `;
}

// ---------- UPDATE PRICES ONLY (NO RE-RENDER) ----------
function updatePricesOnly(newPrices) {
    if (!newPrices || Object.keys(newPrices).length === 0) return;

    // Update table rows
    const rows = DOM.tableBody.querySelectorAll('tr');
    rows.forEach(row => {
        const pair = row.dataset.pair;
        const exchange = row.dataset.exchange;
        if (!pair || !exchange) return;

        const data = newPrices[pair]?.[exchange];
        if (!data) return;

        const priceSpan = row.querySelector('.price-number');
        if (priceSpan) {
            const oldPrice = parseFloat(priceSpan.dataset.price || 0);
            const newPrice = data.price;

            if (oldPrice > 0 && oldPrice !== newPrice) {
                const direction = newPrice > oldPrice ? 'up' : 'down';
                const flashClass = direction === 'up' ? 'flash-up' : 'flash-down';
                priceSpan.className = `price-number ${flashClass}`;
                setTimeout(() => {
                    priceSpan.className = `price-number ${data.change_24h >= 0 ? 'up' : 'down'}`;
                }, 300);
            }

            priceSpan.textContent = `$${newPrice.toFixed(2)}`;
            priceSpan.dataset.price = newPrice;
        }

        const changeBadge = row.querySelector('.change-badge');
        if (changeBadge) {
            const change = data.change_24h || 0;
            changeBadge.textContent = `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
            changeBadge.className = `change-badge ${change >= 0 ? 'positive' : 'negative'}`;
        }

        const volCell = row.querySelector('td:nth-child(5)');
        if (volCell) {
            volCell.textContent = formatVolume(data.volume_24h);
        }
    });

    // Update watchlist
    const watchItems = DOM.watchlist.querySelectorAll('.watchlist-item');
    watchItems.forEach(item => {
        const pair = item.dataset.pair;
        if (!pair) return;
        const data = newPrices[pair];
        if (!data) return;

        const firstEx = Object.keys(data)[0];
        if (!firstEx) return;

        const priceData = data[firstEx];
        const priceDiv = item.querySelector('.pair-price');
        const changeDiv = item.querySelector('.pair-change');

        if (priceDiv) {
            priceDiv.textContent = `$${priceData.price.toFixed(2)}`;
            priceDiv.className = `pair-price ${priceData.change_24h >= 0 ? 'up' : 'down'}`;
        }
        if (changeDiv) {
            changeDiv.textContent = `${priceData.change_24h >= 0 ? '+' : ''}${(priceData.change_24h || 0).toFixed(2)}%`;
            changeDiv.className = `pair-change ${priceData.change_24h >= 0 ? 'up' : 'down'}`;
        }
    });

    // Update ticker prices
    const tickerPrices = DOM.tickerTape.querySelectorAll('.ticker-item .price');
    tickerPrices.forEach(el => {
        const pair = el.dataset.pair;
        if (!pair) return;
        const data = newPrices[pair];
        if (!data) return;
        const firstEx = Object.keys(data)[0];
        if (!firstEx) return;
        el.textContent = `$${data[firstEx].price.toFixed(2)}`;
    });

    // Update stats
    renderMarketStats(newPrices);
    updateLastUpdate();

    // Update indicator
    DOM.updateIndicator.textContent = `● LIVE`;
    DOM.updateIndicator.style.color = 'var(--accent-green)';
}

// ---------- ACTION FUNCTIONS ----------
window.showDetails = function(pair) {
    const data = State.prices[pair];
    if (!data) return;
    const exchanges = Object.keys(data);
    let msg = `📊 ${pair.replace('USDT', '/USDT')}\n${'═'.repeat(30)}\n`;
    exchanges.forEach(ex => {
        const d = data[ex];
        msg += `${ex.toUpperCase()}: $${d.price.toFixed(2)} | ${d.change_24h?.toFixed(2) || '0'}%\n`;
    });
    alert(msg);
};

window.openTrade = function(pair) {
    const urls = {
        binance: `https://www.binance.com/en/trade/${pair}`,
        kucoin: `https://trade.kucoin.com/${pair}`,
        bybit: `https://www.bybit.com/trade/spot/${pair}`,
        coingecko: `https://www.coingecko.com/en/coins/${pair.toLowerCase().replace('usdt', '')}`,
    };
    const exchange = State.selectedExchange !== 'all' ? State.selectedExchange : 'binance';
    window.open(urls[exchange] || urls.binance, '_blank');
};

// ---------- EVENT HANDLERS ----------
function setupEventListeners() {
    // Refresh button
    DOM.refreshBtn.addEventListener('click', () => {
        if (useSSE && eventSource) {
            connectSSE();
        } else {
            fetchPricesREST(State.activePairs).then(data => {
                if (data) handlePriceUpdate(data);
            }).catch(console.error);
        }
        showToast('Refreshing data...', 'info', 2000);
    });

    // Exchange filter
    DOM.exchangeFilter.addEventListener('change', (e) => {
        State.selectedExchange = e.target.value;
        if (State.prices && Object.keys(State.prices).length > 0) {
            renderTable(State.prices);
        }
    });

    // Search pair
    DOM.searchPair.addEventListener('input', (e) => {
        const query = e.target.value.toUpperCase();
        const rows = DOM.tableBody.querySelectorAll('tr');
        rows.forEach(row => {
            const pair = row.dataset.pair;
            if (pair) {
                row.style.display = pair.includes(query) ? '' : 'none';
            }
        });
    });

    // Add pair
    DOM.addPairBtn.addEventListener('click', () => {
        const pair = prompt('Enter trading pair (e.g., MATICUSDT):');
        if (!pair) return;
        const cleanPair = pair.toUpperCase().trim();
        if (!cleanPair.endsWith('USDT')) {
            alert('Pair must end with USDT');
            return;
        }
        if (State.activePairs.includes(cleanPair)) {
            alert(`${cleanPair} is already in watchlist`);
            return;
        }
        State.activePairs.push(cleanPair);
        State.isFirstLoad = true;

        if (useSSE && eventSource) {
            // SSE will auto-update
            showToast(`Added ${cleanPair} ✅`, 'success');
        } else {
            fetchPricesREST(State.activePairs).then(data => {
                if (data) handlePriceUpdate(data);
            }).catch(console.error);
        }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.key === 'r') {
            e.preventDefault();
            DOM.refreshBtn.click();
        }
    });
}

// ---------- INITIALIZATION ----------
function init() {
    console.log('╔═══════════════════════════════════════════════════════════╗');
    console.log('║     ⚡ MK-TRADES ULTRA v4.0 - Dashboard                ║');
    console.log('║     Bloomberg-Style Professional Terminal              ║');
    console.log('║     🔥 REST + SSE - No WebSocket                      ║');
    console.log('╚═══════════════════════════════════════════════════════════╝');

    // Cache DOM elements
    cacheDomElements();

    // Setup event listeners
    setupEventListeners();

    // Initial REST fetch to populate data quickly
    fetchPricesREST(State.activePairs).then(data => {
        if (data) handlePriceUpdate(data);
        updateLastUpdate();
    }).catch(console.error);

    // Then connect SSE for real-time updates
    setTimeout(connectSSE, 1000);

    // Update time and uptime every second
    setInterval(updateLastUpdate, 1000);
    setInterval(updateUptime, 1000);

    console.log('✅ Dashboard ready!');
}

// Handle tab visibility
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        if (eventSource) {
            eventSource.close();
        }
        if (restInterval) {
            clearInterval(restInterval);
        }
    } else {
        if (useSSE) {
            connectSSE();
        } else {
            startRESTPolling();
        }
    }
});

// Start the dashboard when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}