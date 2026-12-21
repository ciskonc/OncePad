// ============================================================================
// core/syntax/regex-worker.js — oncepad M5 L0 declarative syntax packs.
//
// Classic, self-contained IIFE worker. NO import / export / require /
// importScripts / eval / new Function / fetch / DOM. Pure computation only.
// Comments and ALL strings are English-only (check:arch scans core/**/*.js for
// CJK literals and forbidden imports). TextEncoder is a worker global.
//
// Protocol (worker-protocol.ts is the type source of truth):
//   H->W init  { t:'init', gen, sessionId, contents:string[], contentHash }
//   W->H ready { t:'ready', gen, sessionId }
//   H->W run   { t:'run', gen, sessionId, jobId, ruleKey, pattern, flags,
//                leadGuard, limits:{maxPerContent,maxMatches,maxCaptureBytes,
//                maxCaptureLen,maxGroups} }
//   W->H done  { t:'done', gen, sessionId, jobId, ruleKey,
//                matches: Array<[contentIndex, Array<[start,len,captures]>]>,
//                stats: Array<[contentIndex,count,captureBytes]>,
//                matchCount, captureBytes,
//                truncated:{perContent,perRule,captureBytes} }
//   W->H error { t:'rule-error', gen, sessionId, jobId, ruleKey }
//
// start/len are UTF-16 offsets/lengths of the CORE text within the content.
// For leadGuard rules the core is capture group 1 (guard char excluded, N-3);
// otherwise the whole m[0]. Captures are positional 1..maxGroups, each truncated
// to maxCaptureLen chars. stats carry per-content [count, utf8 capture bytes]
// so the host can apply occurrences-weighted budgeting (N-1).
// ============================================================================
;(function () {
  'use strict'

  var contents = []
  var currentSession = -1
  var lastJobId = 0

  function utf8Len (s) {
    return new TextEncoder().encode(s).length
  }

  self.onmessage = function (ev) {
    var msg = ev.data
    if (!msg || typeof msg !== 'object') return
    if (msg.t === 'init') {
      contents = Array.isArray(msg.contents) ? msg.contents : []
      currentSession = msg.sessionId
      lastJobId = 0
      self.postMessage({ t: 'ready', gen: msg.gen, sessionId: msg.sessionId })
      return
    }
    if (msg.t === 'run') {
      // Ignore stale jobs: session must match and jobId must increase.
      if (msg.sessionId !== currentSession) return
      if (typeof msg.jobId === 'number' && msg.jobId <= lastJobId) return
      if (typeof msg.jobId === 'number') lastJobId = msg.jobId
      var result
      try {
        result = runRuleJob(msg)
      } catch (e) {
        result = { t: 'rule-error' }
      }
      result.gen = msg.gen
      result.sessionId = msg.sessionId
      result.jobId = msg.jobId
      result.ruleKey = msg.ruleKey
      self.postMessage(result)
      return
    }
    // Unknown message types are ignored (whitelist).
  }

  function runRuleJob (cfg) {
    var flags = (cfg.flags || '') + (cfg.leadGuard ? 'gd' : 'g')
    var re
    try {
      re = new RegExp(cfg.pattern, flags)
    } catch (e) {
      return { t: 'rule-error' }
    }
    var limits = cfg.limits || {}
    var maxPerContent = limits.maxPerContent || 200
    var maxMatches = limits.maxMatches || 2000
    var maxCaptureBytes = limits.maxCaptureBytes || 262144
    var maxCaptureLen = limits.maxCaptureLen || 512
    var maxGroups = limits.maxGroups || 9

    var matchesByContent = []
    var stats = []
    var matchCount = 0
    var captureBytesTotal = 0
    var truncated = { perContent: false, perRule: false, captureBytes: false }
    var stop = false

    for (var ci = 0; ci < contents.length && !stop; ci++) {
      var content = contents[ci]
      var lines = content.split('\n')
      var base = 0
      var perCount = 0
      var perBytes = 0
      var perMatches = []
      var perContentHit = false
      for (var li = 0; li < lines.length && !perContentHit; li++) {
        var line = lines[li]
        re.lastIndex = 0
        var m
        while ((m = re.exec(line)) !== null) {
          // Per-rule raw match cap (global across contents).
          if (matchCount >= maxMatches) { truncated.perRule = true; stop = true; break }
          // Zero-length match: never collected; advance one code point so the
          // loop progresses (u-mode surrogate aware: advance 2 for >0xFFFF).
          if (m[0].length === 0) {
            var cp = line.codePointAt(re.lastIndex)
            re.lastIndex += (cp !== undefined && cp > 0xFFFF) ? 2 : 1
            if (re.lastIndex > line.length) break
            continue
          }
          // Per-content cap: check BEFORE collecting; once reached, stop
          // scanning this content entirely (remaining lines are not collected).
          if (perCount >= maxPerContent) { truncated.perContent = true; perContentHit = true; break }
          // Core interval (N-3): leadGuard uses capture group 1 (guard char
          // excluded); otherwise the whole m[0].
          var coreStart, coreLen
          if (cfg.leadGuard && m.indices && m.indices[1]) {
            coreStart = m.indices[1][0]
            coreLen = m.indices[1][1] - m.indices[1][0]
          } else {
            coreStart = m.index
            coreLen = m[0].length
          }
          // Positional captures 1..maxGroups, each truncated to maxCaptureLen.
          var caps = []
          var capBytes = 0
          var gCount = Math.min(maxGroups, m.length - 1)
          for (var g = 1; g <= gCount; g++) {
            var cap = m[g]
            if (cap === undefined) { caps.push(''); continue }
            if (cap.length > maxCaptureLen) cap = cap.slice(0, maxCaptureLen)
            caps.push(cap)
            capBytes += utf8Len(cap)
          }
          // Capture-byte budget: do NOT collect this match, stop the rule.
          // captureBytesTotal is the rule-global accumulated bytes (already
          // includes this content's prior matches); perBytes is per-content and
          // must NOT be added here (it would double-count within a content).
          if (captureBytesTotal + capBytes > maxCaptureBytes) {
            truncated.captureBytes = true
            stop = true
            break
          }
          perMatches.push([base + coreStart, coreLen, caps])
          perCount++
          perBytes += capBytes
          matchCount++
          captureBytesTotal += capBytes
        }
        if (stop) break
        base += line.length + 1 // +1 for the '\n' separator consumed by split
      }
      if (perMatches.length > 0) {
        matchesByContent[ci] = perMatches
        stats.push([ci, perCount, perBytes])
      }
    }

    // Only non-empty content indices are sent.
    var compactMatches = []
    for (var k = 0; k < matchesByContent.length; k++) {
      if (matchesByContent[k]) compactMatches.push([k, matchesByContent[k]])
    }

    return {
      t: 'done',
      matches: compactMatches,
      stats: stats,
      matchCount: matchCount,
      captureBytes: captureBytesTotal,
      truncated: truncated
    }
  }
})()