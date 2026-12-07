# 급등 모멘텀 운영

급등 모멘텀은 나스닥·뉴욕증권거래소·NYSE American 보통주의 완료 일봉으로 볼린저밴드 반등 및 돌파 대기 후보를 계산합니다. 반등 후보에는 직전 20거래일의 일봉 고가·저가 범위에 거래량을 배분한 단기 매물대를 함께 표시합니다.

정기 실행과 수동 실행은 기존 GitHub Actions의 **US stock screener** 워크플로에서 처리합니다. 월간 모멘텀과 급등 모멘텀은 별도 실행 단계로 유지하며, 결과는 다음 경로에서 읽습니다.

- 월간 모멘텀 `web/public/data/latest-results.json`
- 급등 모멘텀 `web/public/data/latest-momentum.json`

급등 모멘텀만 확인할 때는 `python -m momentum.screen --skip-unchanged`를 실행합니다. 같은 기준장의 성공 또는 부분 성공 결과는 재사용합니다. 시세는 `work/momentum/daily-prices`에 캐시합니다.
