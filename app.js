// 전역 상태 변수
let map;
let ps; // 카카오 장소 검색 서비스
let members = []; // 참석자 출발지 배열
let midpoint = null; // 계산된 중간지점 { lat, lng, name }
let waypoints = []; // 선택된 경유지 배열
let overlays = []; // 지도에 그려진 마커/오버레이/선 관리
let currentShortUrl = ''; // 생성된 최신 단축 URL 저장

// 1. 페이지 로드 및 지도 초기화
window.onload = function () {
  if (typeof kakao === 'undefined' || !kakao.maps) {
    alert('카카오맵 API 로드 실패! index.html에 JavaScript 키를 정확히 입력했는지 확인하세요.');
    return;
  }

  const container = document.getElementById('map');
  const options = {
    center: new kakao.maps.LatLng(37.5665, 126.978),
    level: 7,
  };

  map = new kakao.maps.Map(container, options);
  ps = new kakao.maps.services.Places();

  bindEvents();

  setTimeout(() => {
    map.relayout();
    loadFromUrlHash();
  }, 200);
};

window.addEventListener('hashchange', loadFromUrlHash);

// 2. 버튼 및 이벤트 연결
function bindEvents() {
  document.getElementById('addMemberBtn').addEventListener('click', handleAddMember);
  document.getElementById('startKeyword').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') handleAddMember();
  });

  document.getElementById('calcMidpointBtn').addEventListener('click', calculateFairMidpoint);
  document.getElementById('searchPlaceBtn').addEventListener('click', handleSearchPlaces);
  document.getElementById('placeKeyword').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') handleSearchPlaces();
  });

  document.getElementById('optimizeRouteBtn').addEventListener('click', optimizeWaypointsTSP);
  document.getElementById('demoBtn').addEventListener('click', loadDemoData);
  document.getElementById('shareBtn').addEventListener('click', openShareModal);

  // 공유 모달 버튼들
  document.getElementById('closeModalBtn').addEventListener('click', () => {
    document.getElementById('shareModal').classList.add('hidden');
  });
  document.getElementById('copyOnlyUrlBtn').addEventListener('click', () => {
    copyTextToClipboard(currentShortUrl, '✅ 짧은 링크 주소만 복사되었습니다!');
  });
  document.getElementById('copyFullMsgBtn').addEventListener('click', () => {
    copyTextToClipboard(buildShareMessage(currentShortUrl), '✅ 카톡용 요약 메시지와 짧은 링크가 복사되었습니다!');
  });
  document.getElementById('nativeShareBtn').addEventListener('click', async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `📍 MeetPoint - ${midpoint.name}`,
          text: buildShareMessage(currentShortUrl),
        });
      } catch (e) {}
    }
  });
}

// 3. 참석자 출발지 검색 및 추가
function handleAddMember() {
  const nameInput = document.getElementById('memberName');
  const keywordInput = document.getElementById('startKeyword');
  const modeSelect = document.getElementById('transportMode');

  const name = nameInput.value.trim() || `참석자 ${members.length + 1}`;
  const keyword = keywordInput.value.trim();
  const weight = parseFloat(modeSelect.value);
  const modeLabel = modeSelect.options[modeSelect.selectedIndex].text.split(' ')[0];

  if (!keyword) {
    alert('출발역 또는 장소를 입력해주세요.');
    return;
  }

  ps.keywordSearch(keyword, (data, status) => {
    if (status === kakao.maps.services.Status.OK) {
      const place = data[0];
      members.push({
        id: Date.now() + Math.random(),
        name,
        placeName: place.place_name,
        lat: parseFloat(place.y),
        lng: parseFloat(place.x),
        weight,
        modeLabel,
      });
      nameInput.value = '';
      keywordInput.value = '';
      renderMemberList();
      renderMap();
    } else {
      alert('장소를 찾을 수 없습니다. 정확한 역명이나 건물명을 입력해주세요.');
    }
  });
}

function removeMember(id) {
  members = members.filter((m) => m.id !== id);
  renderMemberList();
  renderMap();
}

function renderMemberList() {
  const list = document.getElementById('memberList');
  list.innerHTML = members
    .map(
      (m) => `
    <li>
      <div class="item-info">
        <span class="item-title">${m.modeLabel || '🚇'} ${m.name} · ${m.placeName}</span>
      </div>
      <button class="del-btn" onclick="removeMember(${m.id})">✕</button>
    </li>
  `
    )
    .join('');
}

// 4. [핵심 알고리즘 1] 가중치 & 최소 분산 공평 중간지점 계산
function calculateFairMidpoint() {
  if (members.length < 2) {
    alert('최소 2명 이상의 출발지를 추가해주세요!');
    return;
  }

  let weightedLatSum = 0;
  let weightedLngSum = 0;
  let totalWeight = 0;

  members.forEach((m) => {
    const w = m.weight || 1.0;
    weightedLatSum += m.lat * w;
    weightedLngSum += m.lng * w;
    totalWeight += w;
  });

  let centerLat = weightedLatSum / totalWeight;
  let centerLng = weightedLngSum / totalWeight;

  let step = 0.005;
  for (let iter = 0; iter < 30; iter++) {
    let bestLat = centerLat;
    let bestLng = centerLng;
    let bestLoss = evaluateFairnessLoss(centerLat, centerLng);

    const candidates = [
      [centerLat + step, centerLng],
      [centerLat - step, centerLng],
      [centerLat, centerLng + step],
      [centerLat, centerLng - step],
    ];

    candidates.forEach(([cLat, cLng]) => {
      const loss = evaluateFairnessLoss(cLat, cLng);
      if (loss < bestLoss) {
        bestLoss = loss;
        bestLat = cLat;
        bestLng = cLng;
      }
    });
    centerLat = bestLat;
    centerLng = bestLng;
    step *= 0.9;
  }

  const centerLoc = new kakao.maps.LatLng(centerLat, centerLng);
  ps.categorySearch(
    'SW8',
    (data, status) => {
      if (status === kakao.maps.services.Status.OK && data.length > 0) {
        const nearestStation = data[0];
        finalizeMidpoint(
          parseFloat(nearestStation.y),
          parseFloat(nearestStation.x),
          `${nearestStation.place_name} 인근`
        );
      } else {
        finalizeMidpoint(centerLat, centerLng, '추천 중심 상권');
      }
    },
    { location: centerLoc, radius: 3000, sort: kakao.maps.services.SortBy.DISTANCE }
  );
}

function evaluateFairnessLoss(lat, lng) {
  const weightedDists = members.map((m) => getDistanceKm(lat, lng, m.lat, m.lng) * (m.weight || 1.0));
  const avg = weightedDists.reduce((a, b) => a + b, 0) / weightedDists.length;
  const variance = weightedDists.reduce((acc, d) => acc + Math.pow(d - avg, 2), 0) / weightedDists.length;
  const stdDev = Math.sqrt(variance);
  return avg + stdDev * 0.8;
}

function finalizeMidpoint(lat, lng, name) {
  midpoint = { lat, lng, name };

  const dists = members.map((m) => getDistanceKm(lat, lng, m.lat, m.lng));
  const avgDist = dists.length > 0 ? dists.reduce((a, b) => a + b, 0) / dists.length : 0;
  const variance =
    dists.length > 0 ? dists.reduce((acc, d) => acc + Math.pow(d - avgDist, 2), 0) / dists.length : 0;
  const stdDev = Math.sqrt(variance);

  const score = Math.max(55, Math.min(99, Math.round(100 - (stdDev / (avgDist || 1)) * 45)));

  document.getElementById('midpointResultCard').classList.remove('hidden');
  document.getElementById('routeCard').classList.remove('hidden');
  document.getElementById('midpointTitle').textContent = `★ 추천 지점: ${name}`;
  document.getElementById('avgDistance').textContent = `약 ${avgDist.toFixed(1)} km`;
  document.getElementById('fairnessScore').textContent = `${score}점 / 100점`;

  try {
    window.history.replaceState(null, '', `#c=${encodeCompactState()}`);
  } catch (e) {}

  renderMap();
}

// 5. 추천 중간지점 반경 내 경유지 검색
function handleSearchPlaces() {
  if (!midpoint) {
    alert('먼저 중간지점을 계산해주세요.');
    return;
  }
  const keyword = document.getElementById('placeKeyword').value.trim();
  if (!keyword) return;

  const centerLoc = new kakao.maps.LatLng(midpoint.lat, midpoint.lng);
  ps.keywordSearch(
    keyword,
    (data, status) => {
      const list = document.getElementById('searchResultList');
      if (status !== kakao.maps.services.Status.OK) {
        list.innerHTML = '<li>주변 검색 결과가 없습니다.</li>';
        return;
      }
      list.innerHTML = data
        .slice(0, 8)
        .map(
          (place) => `
        <li>
          <div class="item-info">
            <span class="item-title">${place.place_name}</span>
            <span class="item-sub">${place.road_address_name || place.address_name}</span>
          </div>
          <button class="btn btn-outline btn-sm" onclick='addWaypoint(${JSON.stringify({
            name: place.place_name,
            lat: parseFloat(place.y),
            lng: parseFloat(place.x),
          })})'>+ 담기</button>
        </li>
      `
        )
        .join('');
    },
    { location: centerLoc, radius: 2000 }
  );
}

function addWaypoint(place) {
  if (waypoints.some((w) => w.name === place.name)) {
    alert('이미 코스에 추가된 장소입니다.');
    return;
  }
  waypoints.push({ id: Date.now() + Math.random(), ...place });
  renderWaypointList();
  renderMap();
}

function removeWaypoint(id) {
  waypoints = waypoints.filter((w) => w.id !== id);
  renderWaypointList();
  renderMap();
}

function renderWaypointList() {
  const list = document.getElementById('waypointList');
  list.innerHTML = waypoints
    .map(
      (w, idx) => `
    <li>
      <div class="item-info">
        <span class="item-title">${idx + 1}차 · ${w.name}</span>
      </div>
      <button class="del-btn" onclick="removeWaypoint(${w.id})">✕</button>
    </li>
  `
    )
    .join('');

  updateRouteSummary();
}

// 6. [핵심 알고리즘 2] 다중 경유지 최적 동선 정렬 (Nearest Neighbor + 2-opt)
function optimizeWaypointsTSP() {
  if (!midpoint || waypoints.length < 2) {
    alert('최적화할 경유지를 2개 이상 추가해주세요!');
    return;
  }

  let unvisited = [...waypoints];
  let ordered = [];
  let currLat = midpoint.lat;
  let currLng = midpoint.lng;

  while (unvisited.length > 0) {
    let nearestIdx = 0;
    let minDist = Infinity;
    unvisited.forEach((wp, idx) => {
      const d = getDistanceKm(currLat, currLng, wp.lat, wp.lng);
      if (d < minDist) {
        minDist = d;
        nearestIdx = idx;
      }
    });
    const nextWp = unvisited.splice(nearestIdx, 1)[0];
    ordered.push(nextWp);
    currLat = nextWp.lat;
    currLng = nextWp.lng;
  }

  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < ordered.length - 1; i++) {
      for (let k = i + 1; k < ordered.length; k++) {
        const newRoute = twoOptSwap(ordered, i, k);
        if (calcTotalRouteDistance(newRoute) < calcTotalRouteDistance(ordered)) {
          ordered = newRoute;
          improved = true;
        }
      }
    }
  }

  waypoints = ordered;
  renderWaypointList();
  renderMap();
}

function twoOptSwap(route, i, k) {
  const start = route.slice(0, i);
  const middle = route.slice(i, k + 1).reverse();
  const end = route.slice(k + 1);
  return [...start, ...middle, ...end];
}

function calcTotalRouteDistance(route) {
  if (!midpoint || route.length === 0) return 0;
  let total = getDistanceKm(midpoint.lat, midpoint.lng, route[0].lat, route[0].lng);
  for (let i = 0; i < route.length - 1; i++) {
    total += getDistanceKm(route[i].lat, route[i].lng, route[i + 1].lat, route[i + 1].lng);
  }
  return total;
}

function updateRouteSummary() {
  const summaryEl = document.getElementById('routeSummary');
  if (!midpoint || waypoints.length === 0) {
    summaryEl.classList.add('hidden');
    return;
  }
  const totalKm = calcTotalRouteDistance(waypoints);
  const walkMinutes = Math.round((totalKm / 4.0) * 60);
  summaryEl.classList.remove('hidden');
  summaryEl.textContent = `총 이동 거리: ${totalKm.toFixed(2)}km (도보 약 ${walkMinutes}분 소요)`;
}

// 7. 하버사인(Haversine) 거리 계산 공식
function getDistanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// 8. 지도 위 마커, 라벨, 동선 폴리라인 렌더링
function renderMap() {
  if (!map) return;
  overlays.forEach((o) => o.setMap(null));
  overlays = [];

  const bounds = new kakao.maps.LatLngBounds();

  members.forEach((m) => {
    const pos = new kakao.maps.LatLng(m.lat, m.lng);
    bounds.extend(pos);
    addCustomBadge(pos, `🔵 ${m.name} (${m.placeName})`, '#2563eb');
  });

  if (midpoint) {
    const midPos = new kakao.maps.LatLng(midpoint.lat, midpoint.lng);
    bounds.extend(midPos);
    addCustomBadge(midPos, `🔴 ${midpoint.name}`, '#dc2626');

    members.forEach((m) => {
      const line = new kakao.maps.Polyline({
        path: [new kakao.maps.LatLng(m.lat, m.lng), midPos],
        strokeWeight: 2,
        strokeColor: '#94a3b8',
        strokeOpacity: 0.8,
        strokeStyle: 'dashed',
      });
      line.setMap(map);
      overlays.push(line);
    });
  }

  if (midpoint && waypoints.length > 0) {
    const routePath = [new kakao.maps.LatLng(midpoint.lat, midpoint.lng)];

    waypoints.forEach((wp, idx) => {
      const pos = new kakao.maps.LatLng(wp.lat, wp.lng);
      bounds.extend(pos);
      routePath.push(pos);
      addCustomBadge(pos, `🟢 ${idx + 1}차: ${wp.name}`, '#059669');
    });

    const routeLine = new kakao.maps.Polyline({
      path: routePath,
      strokeWeight: 4,
      strokeColor: '#10b981',
      strokeOpacity: 0.9,
      strokeStyle: 'solid',
    });
    routeLine.setMap(map);
    overlays.push(routeLine);
  }

  if (members.length > 0 || midpoint) {
    map.setBounds(bounds);
  }
}

function addCustomBadge(position, text, bgColor) {
  const content = `<div style="background:${bgColor}; color:#fff; padding:5px 10px; border-radius:20px; font-size:12px; font-weight:700; box-shadow:0 2px 6px rgba(0,0,0,0.25); white-space:nowrap;">${text}</div>`;
  const overlay = new kakao.maps.CustomOverlay({
    position,
    content,
    yAnchor: 1.3,
  });
  overlay.setMap(map);
  overlays.push(overlay);
}

// 9. 발표 시연용 원클릭 데모 데이터
function loadDemoData() {
  members = [
    { id: 1, name: '민수', placeName: '강남역', lat: 37.4979, lng: 127.0276, weight: 1.0, modeLabel: '🚇' },
    { id: 2, name: '지은', placeName: '홍대입구역', lat: 37.5575, lng: 126.9245, weight: 1.3, modeLabel: '🚶' },
    { id: 3, name: '현우', placeName: '건대입구역', lat: 37.5404, lng: 127.0692, weight: 1.0, modeLabel: '🚇' },
    { id: 4, name: '수진', placeName: '사당역', lat: 37.4765, lng: 126.9816, weight: 0.8, modeLabel: '🚗' },
  ];
  renderMemberList();
  calculateFairMidpoint();
}

// 10. [초경량 직렬화 + 다중 무료 단축 URL API 폴백 엔진]
function encodeCompactState() {
  const midStr = midpoint ? `${midpoint.name}|${midpoint.lat.toFixed(4)}|${midpoint.lng.toFixed(4)}` : '';
  const memStr = members
    .map((m) => `${m.name}|${m.placeName}|${m.lat.toFixed(4)}|${m.lng.toFixed(4)}`)
    .join('~');
  const wpStr = waypoints
    .map((w) => `${w.name}|${w.lat.toFixed(4)}|${w.lng.toFixed(4)}`)
    .join('~');

  const raw = `${midStr}@@${memStr}@@${wpStr}`;
  const bytes = new TextEncoder().encode(raw);
  let binStr = '';
  bytes.forEach((b) => (binStr += String.fromCharCode(b)));
  return btoa(binStr).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeCompactState(encoded) {
  let base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';

  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  const raw = new TextDecoder().decode(bytes);
  const [midStr, memStr, wpStr] = raw.split('@@');

  if (midStr) {
    const [name, lat, lng] = midStr.split('|');
    midpoint = { name, lat: parseFloat(lat), lng: parseFloat(lng) };
  }
  if (memStr) {
    members = memStr.split('~').map((item, idx) => {
      const [name, placeName, lat, lng] = item.split('|');
      return { id: idx + 1, name, placeName, lat: parseFloat(lat), lng: parseFloat(lng), weight: 1.0, modeLabel: '🚇' };
    });
  }
  if (wpStr) {
    waypoints = wpStr.split('~').map((item, idx) => {
      const [name, lat, lng] = item.split('|');
      return { id: idx + 100, name, lat: parseFloat(lat), lng: parseFloat(lng) };
    });
  }
}

// 3개 무료 단축 URL API를 순차적으로 시도하여 무조건 짧은 주소 반환
async function shortenUrlWithFallback(longUrl) {
  const encodedTarget = encodeURIComponent(longUrl);

  // 1순위: is.gd 무료 API
  try {
    const res1 = await fetch(`https://is.gd/create.php?format=json&url=${encodedTarget}`);
    const data1 = await res1.json();
    if (data1 && data1.shorturl) return data1.shorturl;
  } catch (e) {}

  // 2순위: v.gd 무료 API
  try {
    const res2 = await fetch(`https://v.gd/create.php?format=json&url=${encodedTarget}`);
    const data2 = await res2.json();
    if (data2 && data2.shorturl) return data2.shorturl;
  } catch (e) {}

  // 3순위: urlvanish 무료 API
  try {
    const res3 = await fetch(`https://urlvanish.com/api/shorten?format=json&url=${encodedTarget}`);
    const data3 = await res3.json();
    if (data3 && data3.shorturl) return data3.shorturl;
  } catch (e) {}

  // 모든 외부 API 차단 시 원본 해시 URL 반환
  return longUrl;
}

function buildShareMessage(url) {
  const wpSummary =
    waypoints.length > 0
      ? `\n🗺️ 추천 동선: ${waypoints.map((w, i) => `${i + 1}차 ${w.name}`).join(' → ')}`
      : '';
  return `📍 [MeetPoint 약속 코스]\n★ 중간지점: ${midpoint.name}${wpSummary}\n\n👇 지도에서 바로 확인하기\n${url}`;
}

async function openShareModal() {
  if (!midpoint) {
    alert('먼저 [🎯 공평한 중간지점 찾기] 버튼을 눌러 중간지점을 구한 뒤 공유해주세요!');
    return;
  }

  const shareBtn = document.getElementById('shareBtn');
  const originalText = shareBtn.textContent;
  shareBtn.textContent = '⏳ 단축 URL 생성 중...';
  shareBtn.disabled = true;

  try {
    const compactCode = encodeCompactState();
    const fullHashUrl = `${window.location.origin}${window.location.pathname}#c=${compactCode}`;
    currentShortUrl = await shortenUrlWithFallback(fullHashUrl);

    // 팝업창에 생성된 짧은 URL 표시
    document.getElementById('shortUrlInput').value = currentShortUrl;
    document.getElementById('shareModal').classList.remove('hidden');

    // 모바일 환경이면 '스마트폰 공유 창 열기' 버튼도 함께 활성화
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    if (isMobile && navigator.share) {
      document.getElementById('nativeShareBtn').classList.remove('hidden');
    }
  } finally {
    shareBtn.textContent = originalText;
    shareBtn.disabled = false;
  }
}

async function copyTextToClipboard(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    alert(successMsg);
  } catch (e) {
    prompt('아래 내용을 복사해 카카오톡에 붙여넣으세요:', text);
  }
}

function loadFromUrlHash() {
  const hash = window.location.hash;
  const params = new URLSearchParams(window.location.search);

  let compactData = null;
  if (hash && hash.includes('c=')) {
    compactData = hash.split('c=')[1].split('&')[0];
  } else if (params.get('c')) {
    compactData = params.get('c');
  }

  if (!compactData) return;

  try {
    decodeCompactState(compactData);
    renderMemberList();
    if (midpoint) {
      finalizeMidpoint(midpoint.lat, midpoint.lng, midpoint.name);
      renderWaypointList();
    }
    renderMap();
  } catch (e) {
    console.error('공유 링크 복원 실패:', e);
  }
}