# WorkAdventure 的 play、back 加一个 redis，合成一个镜像，跑在 Cloudflare Containers 里（Cloudflare 不支持多容器编排）。
# 地图、图片、Little City 编辑器都是静态文件，由前面的 Worker 直接给出，不进这个镜像；所以没有 map-storage。
ARG VERSION=v1.35.3
FROM thecodingmachine/workadventure-back:${VERSION} AS back
FROM thecodingmachine/workadventure-play:${VERSION}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends redis-server && rm -rf /var/lib/apt/lists/*
# back 和 play 来自同一个仓库、同一个版本：libs 相同；back 自己的依赖放在 back/node_modules，优先于 play 的。
COPY --from=back /usr/src/back /usr/src/back
COPY --from=back /usr/src/node_modules /usr/src/back/node_modules
COPY start.sh /usr/local/bin/start.sh
RUN chmod +x /usr/local/bin/start.sh && mkdir -p /var/lib/wa-redis && chown node /var/lib/wa-redis
USER node
EXPOSE 3000 3001 8080
ENTRYPOINT ["/usr/local/bin/start.sh"]
