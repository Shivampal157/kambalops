# Multi-stage single-container build (AWS App Runner / ECS Fargate / Lightsail / Render)
FROM node:22-alpine AS frontend-build
WORKDIR /ui
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /srv
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt "uvicorn[standard]>=0.32.0" "moto[dynamodb,events,sns,s3]>=5.0.0"

COPY backend/app ./backend/app
COPY infra/cedar ./infra/cedar
COPY --from=frontend-build /ui/dist ./frontend/dist

WORKDIR /srv/backend
ENV AWS_MODE=embedded
ENV PORT=8000
EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
