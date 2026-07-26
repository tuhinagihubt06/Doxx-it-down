"""
app.py — Flask server for OSINT-Privacy-Scanner
"""

import json
import sqlite3
from flask import Flask, request, jsonify, render_template, Response
from privacy_scanner import (
    check_platform, calculate_risk, save_scan_history,
    init_db, DB_PATH, max_score, PLATFORMS, score_per_hit,
)
import requests

app = Flask(__name__)


def query_db(sql, args=(), one=False):
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    cur.execute(sql, args)
    rows = cur.fetchall()
    conn.close()
    result = [dict(r) for r in rows]
    return result[0] if (one and result) else result


# ── Routes ──────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/scan-stream")
def api_scan_stream():
    """
    GET /api/scan-stream?username=someuser
    Streams one result per platform as Server-Sent Events, so the
    frontend can render progress live instead of waiting on one
    big blocking response.

    Each event is a JSON line:
      {"type": "checking", "platform": "GitHub"}
      {"type": "result",   "platform": "GitHub", "found": true, "detail": "HTTP 200"}
      {"type": "done",     "score": 75, "max_score": 200, "risk": "Moderate", "platforms": [...]}
    """
    username = request.args.get("username", "").strip()

    def generate():
        if not username:
            yield f"data: {json.dumps({'type': 'error', 'message': 'Username cannot be empty.'})}\n\n"
            return

        score = 0
        results = []

        with requests.Session() as session:
            for platform, config in PLATFORMS.items():
                # Tell the frontend which platform is being checked right now
                yield f"data: {json.dumps({'type': 'checking', 'platform': platform})}\n\n"

                exists, detail = check_platform(session, platform, config, username)
                results.append((platform, exists, detail))
                if exists:
                    score += score_per_hit

                # Send the result the instant it's known
                yield f"data: {json.dumps({'type': 'result', 'platform': platform, 'found': exists, 'detail': detail})}\n\n"

        risk = calculate_risk(score)
        save_scan_history(username, score, risk)

        platforms = [{"platform": p, "found": f, "detail": d} for p, f, d in results]
        yield f"data: {json.dumps({'type': 'done', 'username': username, 'score': score, 'max_score': max_score, 'risk': risk, 'platforms': platforms})}\n\n"

    return Response(generate(), mimetype="text/event-stream", headers={
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",   # disable proxy buffering so events flush immediately
    })


@app.route("/api/history")
def api_history():
    limit = request.args.get("limit", 10, type=int)
    rows  = query_db(
        "SELECT username, score, risk, timestamp FROM scan_history "
        "ORDER BY timestamp DESC LIMIT ?", (limit,)
    )
    return jsonify(rows)


@app.route("/api/search")
def api_search():
    username = request.args.get("username", "").strip()
    if not username:
        return jsonify({"error": "username parameter required"}), 400
    rows = query_db(
        "SELECT username, score, risk, timestamp FROM scan_history "
        "WHERE username=? ORDER BY timestamp DESC", (username,)
    )
    return jsonify(rows)


@app.route("/api/stats")
def api_stats():
    total          = query_db("SELECT COUNT(*) AS total FROM scan_history", one=True)
    risk_breakdown = query_db("SELECT risk, COUNT(*) AS count FROM scan_history GROUP BY risk")
    top_user       = query_db(
        "SELECT username, COUNT(*) AS count FROM scan_history "
        "GROUP BY username ORDER BY count DESC LIMIT 1", one=True
    )
    trend = query_db(
        "SELECT score, timestamp FROM scan_history ORDER BY timestamp DESC LIMIT 10"
    )
    trend.reverse()

    return jsonify({
        "total_scans":    total["total"] if total else 0,
        "risk_breakdown": risk_breakdown,
        "most_scanned":   top_user or {},
        "trend":          trend,
    })


@app.route("/api/scans-per-day")
def api_scans_per_day():
    rows = query_db("""
        SELECT
            CASE strftime('%w', timestamp)
                WHEN '0' THEN 'Sun' WHEN '1' THEN 'Mon' WHEN '2' THEN 'Tue'
                WHEN '3' THEN 'Wed' WHEN '4' THEN 'Thu' WHEN '5' THEN 'Fri'
                WHEN '6' THEN 'Sat'
            END AS day,
            strftime('%w', timestamp) AS day_num,
            COUNT(*) AS count
        FROM scan_history
        GROUP BY strftime('%w', timestamp)
        ORDER BY CAST(strftime('%w', timestamp) AS INTEGER)
    """)
    return jsonify(rows)


# ── Entry point ─────────────────────────────────────────────

if __name__ == "__main__":
    init_db()
    app.run(debug=True, port=5000, threaded=True)