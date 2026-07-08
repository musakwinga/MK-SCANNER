#!/usr/bin/env python3
"""
MK-TRADES ULTRA SERVER - FIXED VERSION
No WebSocket errors, proper rate limiting, stable connections
"""

import json
import time
import logging
from datetime import datetime, timezone
from typing import Dict, List, Optional, Set
from dataclasses import dataclass, field
import threading
import random

from flask import Flask, jsonify, request, Response, stream_with_context
from flask_cors import CORS
import requests
from concurrent.futures import ThreadPoolExecutor, as_completed

# ============================================================
# CONFIGURATION
# ============================================================
class Config:
    BINANCE_URL = "https://api.binance.com/api/v3/ticker/24hr"
    KUCOIN_URL = "https://api.kucoin.com/api/v1/market/allTickers"
    BYBIT_URL = "https://api.bybit.com/v5/market/tickers"
    
    # CoinGecko with rate limiting
    COINGECKO_URL = "https://api.coingecko.com/api/v3/simple/price"
    COINGECKO_RATE_LIMIT = 30  # requests per minute
    
    DEFAULT_PAIRS = [
        'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 
        'XRPUSDT', 'ADAUSDT', 'DOTUSDT', 'AVAXUSDT',
        'MATICUSDT', 'LINKUSDT', 'UNIUSDT', 'ATOMUSDT'
    ]
    
    UPDATE_INTERVAL_MS = 500  # 500ms = 2 updates per second
    CACHE_DURATION_MS = 200
    TIMEOUT_SECONDS = 5

# ============================================================
# LOGGING
# ============================================================
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

# ============================================================
# EXCHANGE CONNECTOR - WITH RATE LIMITING
# ============================================================
class ExchangeConnector:
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update({
            'User-Agent': 'MK-TRADES/4.0',
            'Accept': 'application/json',
            'Connection': 'keep-alive'
        })
        self.executor = ThreadPoolExecutor(max_workers=5)
        self.coingecko_last_call = 0
        self.coingecko_calls = 0
        self.coingecko_reset_time = time.time()
        
    def _rate_limit_coingecko(self):
        """Rate limit CoinGecko calls to avoid 429 errors"""
        current_time = time.time()
        
        # Reset counter every minute
        if current_time - self.coingecko_reset_time > 60:
            self.coingecko_calls = 0
            self.coingecko_reset_time = current_time
        
        # If we've hit the limit, wait
        if self.coingecko_calls >= Config.COINGECKO_RATE_LIMIT:
            wait_time = 60 - (current_time - self.coingecko_reset_time)
            if wait_time > 0:
                logger.info(f"CoinGecko rate limit reached, waiting {wait_time:.1f}s")
                time.sleep(wait_time + 1)
                self.coingecko_calls = 0
                self.coingecko_reset_time = time.time()
        
        self.coingecko_calls += 1
        
    def fetch_binance(self, pairs: List[str]) -> Dict:
        """Fetch from Binance"""
        try:
            start = time.perf_counter()
            response = self.session.get(
                Config.BINANCE_URL,
                timeout=Config.TIMEOUT_SECONDS
            )
            response.raise_for_status()
            data = response.json()
            
            result = {}
            for item in data:
                symbol = item['symbol']
                if symbol in pairs:
                    price = float(item['lastPrice'])
                    result[symbol] = {
                        'exchange': 'binance',
                        'exchange_display': 'Binance',
                        'price': price,
                        'change_24h': float(item['priceChangePercent']),
                        'volume_24h': float(item['quoteVolume']),
                        'high': float(item['highPrice']),
                        'low': float(item['lowPrice']),
                        'bid': float(item.get('bidPrice', price)),
                        'ask': float(item.get('askPrice', price)),
                    }
            latency = (time.perf_counter() - start) * 1000
            logger.debug(f"Binance: {len(result)} pairs in {latency:.0f}ms")
            return result
        except Exception as e:
            logger.error(f"Binance error: {e}")
            return {}
    
    def fetch_kucoin(self, pairs: List[str]) -> Dict:
        """Fetch from KuCoin"""
        try:
            start = time.perf_counter()
            response = self.session.get(
                Config.KUCOIN_URL,
                timeout=Config.TIMEOUT_SECONDS
            )
            response.raise_for_status()
            data = response.json()
            
            result = {}
            if data.get('code') == '200000':
                for item in data.get('data', {}).get('ticker', []):
                    symbol = item['symbol'].replace('-', '')
                    if symbol in pairs:
                        try:
                            price = float(item.get('last', 0))
                            volume = float(item.get('vol', 0))
                            result[symbol] = {
                                'exchange': 'kucoin',
                                'exchange_display': 'KuCoin',
                                'price': price,
                                'change_24h': float(item.get('changeRate', 0)) * 100,
                                'volume_24h': volume * price if price > 0 else 0,
                                'high': float(item.get('high', price)),
                                'low': float(item.get('low', price)),
                                'bid': float(item.get('buy', price)),
                                'ask': float(item.get('sell', price)),
                            }
                        except (ValueError, TypeError):
                            continue
            latency = (time.perf_counter() - start) * 1000
            logger.debug(f"KuCoin: {len(result)} pairs in {latency:.0f}ms")
            return result
        except Exception as e:
            logger.error(f"KuCoin error: {e}")
            return {}
    
    def fetch_bybit(self, pairs: List[str]) -> Dict:
        """Fetch from Bybit"""
        try:
            start = time.perf_counter()
            response = self.session.get(
                Config.BYBIT_URL,
                params={'category': 'spot'},
                timeout=Config.TIMEOUT_SECONDS
            )
            response.raise_for_status()
            data = response.json()
            
            result = {}
            if data.get('retCode') == 0:
                for item in data.get('result', {}).get('list', []):
                    symbol = item.get('symbol', '')
                    if symbol in pairs:
                        try:
                            price = float(item.get('lastPrice', 0))
                            result[symbol] = {
                                'exchange': 'bybit',
                                'exchange_display': 'Bybit',
                                'price': price,
                                'change_24h': float(item.get('price24hPcnt', 0)) * 100,
                                'volume_24h': float(item.get('turnover24h', 0)),
                                'high': float(item.get('highPrice24h', price)),
                                'low': float(item.get('lowPrice24h', price)),
                                'bid': float(item.get('bid1Price', price)),
                                'ask': float(item.get('ask1Price', price)),
                            }
                        except (ValueError, TypeError):
                            continue
            latency = (time.perf_counter() - start) * 1000
            logger.debug(f"Bybit: {len(result)} pairs in {latency:.0f}ms")
            return result
        except Exception as e:
            logger.error(f"Bybit error: {e}")
            return {}
    
    def fetch_coingecko(self, pairs: List[str]) -> Dict:
        """Fetch from CoinGecko with rate limiting"""
        try:
            self._rate_limit_coingecko()
            
            start = time.perf_counter()
            symbol_map = {
                'BTCUSDT': 'bitcoin',
                'ETHUSDT': 'ethereum',
                'SOLUSDT': 'solana',
                'BNBUSDT': 'binancecoin',
                'XRPUSDT': 'ripple',
                'ADAUSDT': 'cardano',
                'DOTUSDT': 'polkadot',
                'AVAXUSDT': 'avalanche-2',
                'MATICUSDT': 'matic-network',
                'LINKUSDT': 'chainlink',
                'UNIUSDT': 'uniswap',
                'ATOMUSDT': 'cosmos'
            }
            
            ids = [symbol_map.get(p) for p in pairs if p in symbol_map]
            if not ids:
                return {}
            
            response = self.session.get(
                Config.COINGECKO_URL,
                params={
                    'ids': ','.join(ids),
                    'vs_currencies': 'usd',
                    'include_24hr_change': 'true',
                    'include_24hr_vol': 'true'
                },
                timeout=Config.TIMEOUT_SECONDS
            )
            response.raise_for_status()
            data = response.json()
            
            result = {}
            for pair in pairs:
                cg_id = symbol_map.get(pair)
                if cg_id and cg_id in data:
                    price_data = data[cg_id]
                    price = price_data.get('usd', 0)
                    result[pair] = {
                        'exchange': 'coingecko',
                        'exchange_display': 'CoinGecko',
                        'price': price,
                        'change_24h': price_data.get('usd_24h_change', 0),
                        'volume_24h': price_data.get('usd_24h_vol', 0) or 0,
                        'high': price * 1.02,
                        'low': price * 0.98,
                        'bid': price * 0.999,
                        'ask': price * 1.001,
                    }
            latency = (time.perf_counter() - start) * 1000
            logger.debug(f"CoinGecko: {len(result)} pairs in {latency:.0f}ms")
            return result
        except Exception as e:
            logger.error(f"CoinGecko error: {e}")
            return {}
    
    def fetch_all(self, pairs: List[str]) -> Dict:
        """Fetch from all exchanges in parallel"""
        start_time = time.perf_counter()
        
        results = {}
        fetch_tasks = [
            (self.fetch_binance, 'binance'),
            (self.fetch_kucoin, 'kucoin'),
            (self.fetch_bybit, 'bybit'),
            (self.fetch_coingecko, 'coingecko'),
        ]
        
        with ThreadPoolExecutor(max_workers=len(fetch_tasks)) as executor:
            future_to_exchange = {
                executor.submit(fetch_func, pairs): exchange_name
                for fetch_func, exchange_name in fetch_tasks
            }
            
            for future in as_completed(future_to_exchange):
                exchange_name = future_to_exchange[future]
                try:
                    data = future.result(timeout=Config.TIMEOUT_SECONDS + 2)
                    for symbol, exchange_data in data.items():
                        if symbol not in results:
                            results[symbol] = {}
                        results[symbol][exchange_name] = exchange_data
                except Exception as e:
                    logger.error(f"Error fetching from {exchange_name}: {e}")
        
        total_latency = (time.perf_counter() - start_time) * 1000
        logger.info(f"Total fetch: {len(results)} pairs in {total_latency:.0f}ms")
        
        return results

# ============================================================
# PRICE AGGREGATOR
# ============================================================
class PriceAggregator:
    def __init__(self):
        self.connector = ExchangeConnector()
        self.cache = {}
        self.cache_time = 0
        self.update_count = 0
        self.total_latency = 0
        self.avg_latency = 0
        self._lock = threading.Lock()
        
    def get_prices(self, pairs: List[str]) -> Dict:
        """Get prices with caching"""
        current_time = time.time() * 1000
        
        if current_time - self.cache_time < Config.CACHE_DURATION_MS:
            return self.cache
        
        with self._lock:
            try:
                data = self.connector.fetch_all(pairs)
                if data and len(data) > 0:
                    self.cache = data
                    self.cache_time = current_time
                    self.update_count += 1
                    logger.debug(f"Cache updated: {len(data)} pairs")
            except Exception as e:
                logger.error(f"Aggregator error: {e}")
        
        return self.cache
    
    def get_stats(self) -> Dict:
        return {
            'update_count': self.update_count,
            'avg_latency_ms': round(self.avg_latency, 1),
            'cache_age_ms': round((time.time() * 1000 - self.cache_time), 1),
            'cached_pairs': len(self.cache),
        }

# ============================================================
# FLASK APP - REST API ONLY (No WebSocket errors)
# ============================================================
app = Flask(__name__)
CORS(app, resources={r"/*": {"origins": "*"}})

aggregator = PriceAggregator()

# ============================================================
# REST API ENDPOINTS
# ============================================================
@app.route('/api/prices')
def get_prices():
    """Get prices via REST API"""
    start_time = time.perf_counter()
    
    try:
        pairs_param = request.args.get('pairs', '')
        pairs = pairs_param.split(',') if pairs_param else Config.DEFAULT_PAIRS
        pairs = [p.strip().upper() for p in pairs if p.strip()]
        pairs = [p for p in pairs if p in Config.DEFAULT_PAIRS]
        if not pairs:
            pairs = Config.DEFAULT_PAIRS[:8]
        
        data = aggregator.get_prices(pairs)
        latency = (time.perf_counter() - start_time) * 1000
        
        return jsonify({
            'success': True,
            'data': data,
            'timestamp': time.time(),
            'latency_ms': round(latency, 1),
            'stats': aggregator.get_stats(),
        })
    
    except Exception as e:
        logger.error(f"API error: {e}")
        return jsonify({
            'success': False,
            'error': str(e),
            'timestamp': time.time()
        }), 500

@app.route('/api/stream')
def stream_prices():
    """SSE stream for real-time updates"""
    def generate():
        while True:
            try:
                data = aggregator.get_prices(Config.DEFAULT_PAIRS)
                yield f"data: {json.dumps({
                    'data': data,
                    'timestamp': time.time(),
                    'stats': aggregator.get_stats()
                })}\n\n"
                time.sleep(0.5)  # 500ms updates
            except Exception as e:
                logger.error(f"SSE error: {e}")
                break
    
    return Response(
        stream_with_context(generate()),
        mimetype='text/event-stream',
        headers={
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
            'Connection': 'keep-alive'
        }
    )

@app.route('/api/stats')
def get_stats():
    return jsonify({
        'success': True,
        'stats': aggregator.get_stats(),
        'timestamp': time.time(),
    })

@app.route('/api/pairs')
def get_pairs():
    return jsonify({
        'success': True,
        'pairs': Config.DEFAULT_PAIRS,
        'timestamp': time.time()
    })

@app.route('/')
def home():
    return jsonify({
        'name': 'MK-TRADES ULTRA Server',
        'version': '4.0',
        'status': 'running',
        'stats': aggregator.get_stats(),
        'endpoints': {
            'GET /api/prices': 'Get price data',
            'GET /api/stats': 'Get server statistics',
            'GET /api/pairs': 'Get supported pairs',
            'GET /api/stream': 'SSE stream for real-time updates',
        }
    })

@app.route('/health')
def health():
    return jsonify({
        'status': 'healthy',
        'timestamp': time.time(),
    })

# ============================================================
# MAIN
# ============================================================
if __name__ == '__main__':
    print("=" * 70)
    print("╔══════════════════════════════════════════════════════════════╗")
    print("║     ⚡ MK-TRADES ULTRA SERVER v4.0 - FIXED               ║")
    print("║     ✅ No WebSocket Errors                               ║")
    print("║     ✅ CoinGecko Rate Limited                            ║")
    print("║     ✅ Stable REST API + SSE                            ║")
    print("╚══════════════════════════════════════════════════════════════╝")
    print("=" * 70)
    
    print(f"\n📊 Monitoring {len(Config.DEFAULT_PAIRS)} trading pairs")
    print(f"🔄 Update Interval: {Config.UPDATE_INTERVAL_MS}ms")
    print(f"🌐 REST API: Enabled")
    print(f"📊 SSE Stream: Enabled")
    
    print("\n📍 Server endpoints:")
    print("   - http://localhost:5000/api/prices")
    print("   - http://localhost:5000/api/stream (SSE)")
    print("   - http://localhost:5000/api/stats")
    
    print("\n🚀 Starting server...")
    print("=" * 70)
    
    app.run(host='0.0.0.0', port=5000, debug=False, threaded=True)