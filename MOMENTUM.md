# 급등 모멘텀 운영

급등 모멘텀은 나스닥·뉴욕증권거래소·NYSE American 보통주의 완료 일봉으로 볼린저밴드 반등과 밴드 안 매물대 돌파 확인 후보를 계산합니다. 새 돌파 후보는 완료 일봉의 몸통이 가까운 저항 매물대 상단을 넘고 종가가 밴드 안에 남은 종목입니다. 반등과 돌파 모두 직전 20거래일의 일봉 고가·저가 범위에 거래량을 배분한 단기 매물대를 표시합니다. 돌파 후보는 30거래일 평균 거래대금 내림차순으로 최대 20종목을 표시합니다.

정기 실행과 수동 실행은 기존 GitHub Actions의 **US stock screener** 워크플로에서 처리합니다. 월간 모멘텀과 급등 모멘텀은 별도 실행 단계로 유지하며, 결과는 다음 경로에서 읽습니다.

- 월간 모멘텀 `web/public/data/latest-results.json`
- 급등 모멘텀 `web/public/data/latest-momentum.json`

급등 모멘텀만 확인할 때는 `python -m momentum.screen --skip-unchanged`를 실행합니다. 같은 기준장의 성공 또는 부분 성공 결과는 재사용합니다. 시세는 `work/momentum/daily-prices`에 캐시합니다.
