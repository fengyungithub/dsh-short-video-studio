# 普通 Docker 镜像（与 AutoDL 镜像共用 deploy/provision；构建脚本见 deploy/README.md）
# 前提：BASE_IMAGE 必须自带 torch 2.12.1+cu130（与 AutoDL 实测环境对齐）
#       pytorch 官方 tag 需自行核对是否存在；不存在时改用 nvidia/cuda + pip 装 torch cu130。
ARG BASE_IMAGE=pytorch/pytorch:2.12.1-cuda13.0-cudnn9-runtime
FROM ${BASE_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive \
    SVS_RUNTIME=docker \
    SVS_DATA_DIR=/data/dsh-svs \
    SVS_CONDA_ROOT=/opt/conda \
    SVS_NODE_DIR=/opt/dsh/node \
    PATH=/opt/dsh/node/bin:/opt/conda/bin:$PATH

COPY deploy /opt/deploy
RUN bash /opt/deploy/provision/01-preflight.sh \
 && bash /opt/deploy/provision/10-system.sh \
 && bash /opt/deploy/provision/11-node.sh \
 && bash /opt/deploy/provision/20-comfy.sh \
 && bash /opt/deploy/provision/21-nodes.sh \
 && bash /opt/deploy/provision/22-model-paths.sh \
 && bash /opt/deploy/provision/23-sources.sh \
 && bash /opt/deploy/provision/30-dsh.sh \
 && bash /opt/deploy/provision/31-home-default.sh \
 && bash /opt/deploy/provision/40-runtime.sh \
 && bash /opt/deploy/provision/90-cleanup.sh

VOLUME ["/data"]
EXPOSE 8188 6008 6006 3090
ENTRYPOINT ["/opt/deploy/docker/entrypoint.sh"]
