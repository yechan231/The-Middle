// 전역 상태 관리
let map;
let ps; // 카카오 장소 검색 객체
let members = []; // 참석자 출발지 배열
let midpoint = null; // 계산된 중간지점 { lat, lng, name }
let waypoints = []; // 선택된 경유지 배열
let overlays = []; // 지도에 그려진 마커/커스텀오버레이/선 관리

// 1. 지도 초기화
window.onload = function () {
  if (typeof kakao === 'undefined' || !kakao.maps) {
    alert('카카오맵 API 로드 실패! index.html에 JavaScript 키를 정확히 입력했는지 확인하세요.');
    return;
  }

  const container = document.getElementById('map');
  const options = {
    center: new kakao.maps.LatLng(37.5665, 126.978), // 초기 중심: 서울시청
    level: 7,
  };

  map = new kakao.maps.Map(container, options);
  ps = new kakao.maps.services.Places();

  loadFromUrlParams();
  bindEvents();
};

// 2. 이벤트 리스너 연결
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
  document.getElementById('shareBtn').addEventListener('click', copyShareLink);
}

// 3. 참석자 출발지 검색 및 추가
function handleAddMember() {
  const nameInput = document.getElementById('memberName');
  const keywordInput = document.getElementById('startKeyword');
  const name = nameInput.value.trim() || `참석자 ${members.length + 1}`;
  const keyword = keywordInput.value.trim();

  if (!keyword) {
    alert('출발역 또는 장소를 입력해주세요.');
    return;
  }

  ps.keywordSearch(keyword, (data, status) => {
    if (status === kakao.maps.services.Status.OK) {
      const place = data[0];
      members.push({
        id: Date.now(),
        name,
        placeName: place.place_name,
        lat: parseFloat(place.y),
        lng: parseFloat(place.x),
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
        <span class="item-title">${m.name} · ${m.placeName}</span>
      </div>
      <button class="del-btn" onclick="removeMember(${m.id})">✕</button>
    </li>
  `
    )
    .join('');
}

// 4. [핵심 알고리즘 1] 공평한 중간지점(Fair Midpoint) 계산 및 주요 거점 스냅핑
function calculateFairMidpoint() {
  if (members.length < 2) {
    alert('최소 2명 이상의 출발지를 추가해주세요!');
    return;
  }

  // 1단계: 기하학적 중심점 계산
  let sumLat = 0;
  let sumLng = 0;
  members.forEach((m) => {
    sumLat += m.lat;
    sumLng += m.lng;
  });
  let centerLat = sumLat / members.length;
  let centerLng = sumLng / members.length;

  // 2단계: 최소 분산(표준편차) 보정 - 경사하강법 근사 탐색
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

  // 3단계: 계산된 좌표 주변 가장 가까운 지하철역/상권으로 스냅핑
  const centerLoc = new kakao.maps.LatLng(centerLat, centerLng);
  ps.categorySearch(
    'SW8', // 지하철역 카테고리 코드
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

// 평균 거리 + 거리 표준편차를 결합한 손실 함수
function evaluateFairnessLoss(lat, lng) {
  const dists = members.map((m) => getDistanceKm(lat, lng, m.lat, m.lng));
  const avg = dists.reduce((a, b) => a + b, 0) / dists.length;
  const variance = dists.reduce((acc, d) => acc + Math.pow(d - avg, 2), 0) / dists.length;
  const stdDev = Math.sqrt(variance);
  return avg + stdDev * 0.8; // 편차에 가중치를 두어 한 명만 멀어지는 현상 방지
}

function finalizeMidpoint(lat, lng, name) {
  midpoint = { lat, lng, name };

  const dists = members.map((m) => getDistanceKm(lat, lng, m.lat, m.lng));
  const avgDist = dists.reduce((a, b) => a + b, 0) / dists.length;
  const variance = dists.reduce((acc, d) => acc + Math.pow(d - avgDist, 2), 0) / dists.length;
  const stdDev = Math.sqrt(variance);

  // 공평도 점수 (100점 만점 환산)
  const score = Math.max(50, Math.min(99, Math.round(100 - (stdDev / (avgDist || 1)) * 45)));

  document.getElementById('midpointResultCard').classList.remove('hidden');
  document.getElementById('routeCard').classList.remove('hidden');
  document.getElementById('midpointTitle').textContent = `★ 추천 지점: ${name}`;
  document.getElementById('avgDistance').textContent = `약 ${avgDist.toFixed(1)} km`;
  document.getElementById('fairnessScore').textContent = `${score}점 / 100점`;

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

  // Step 1: 중간지점에서 가장 가까운 장소부터 방문하는 탐욕(Nearest Neighbor) 초기 경로 생성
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

  // Step 2: 2-opt 알고리즘으로 경로 교차 제거 및 미세 최적화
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
  const walkMinutes = Math.round((totalKm / 4.0) * 60); // 시속 4km 기준 도보 시간
  summaryEl.classList.remove('hidden');
  summaryEl.textContent = `총 이동 거리: ${totalKm.toFixed(2)}km (도보 약 ${walkMinutes}분 소요)`;
}

// 7. 하버사인(Haversine) 공식 기반 두 좌표 간 직선거리(km) 계산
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
  overlays.forEach((o) => o.setMap(null));
  overlays = [];

  const bounds = new kakao.maps.LatLngBounds();

  // 참석자 출발지 표시 (파란 라벨)
  members.forEach((m) => {
    const pos = new kakao.maps.LatLng(m.lat, m.lng);
    bounds.extend(pos);
    addCustomBadge(pos, `🔵 ${m.name} (${m.placeName})`, '#2563eb');
  });

  // 추천 중간지점 표시 (빨간 라벨)
  if (midpoint) {
    const midPos = new kakao.maps.LatLng(midpoint.lat, midpoint.lng);
    bounds.extend(midPos);
    addCustomBadge(midPos, `🔴 ${midpoint.name}`, '#dc2626');

    // 각 출발지에서 중간지점까지 점선 연결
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

  // 다중 경유지 표시 및 실선 동선 연결 (초록 라벨)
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
    { id: 1, name: '민수', placeName: '강남역', lat: 37.4979, lng: 127.0276 },
    { id: 2, name: '지은', placeName: '홍대입구역', lat: 37.5575, lng: 126.9245 },
    { id: 3, name: '현우', placeName: '건대입구역', lat: 37.5404, lng: 127.0692 },
    { id: 4, name: '수진', placeName: '사당역', lat: 37.4765, lng: 126.9816 },
  ];
  renderMemberList();
  calculateFairMidpoint();
}

// 10. URL 파라미터 직렬화 공유 기능
function copyShareLink() {
  const payload = { members, midpoint, waypoints };
  const encoded = btoa(encodeURIComponent(JSON.stringify(payload)));
  const shareUrl = `${window.location.origin}${window.location.pathname}?data=${encoded}`;

  navigator.clipboard.writeText(shareUrl).then(() => {
    alert('현재 약속 코스 링크가 클립보드에 복사되었습니다!');
  });
}

function loadFromUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const data = params.get('data');
  if (!data) return;

  try {
    const parsed = JSON.parse(decodeURIComponent(atob(data)));
    if (parsed.members) members = parsed.members;
    if (parsed.midpoint) midpoint = parsed.midpoint;
    if (parsed.waypoints) waypoints = parsed.waypoints;

    renderMemberList();
    if (midpoint) {
      finalizeMidpoint(midpoint.lat, midpoint.lng, midpoint.name);
      renderWaypointList();
    }
    renderMap();
  } catch (e) {
    console.error('공유 링크 파싱 오류:', e);
  }
}