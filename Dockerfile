FROM --platform=$BUILDPLATFORM node:26-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY web web
RUN mkdir -p dist && npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS server
WORKDIR /src
COPY go.mod main.go ./
COPY --from=web /src/dist dist
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /calendrier .

FROM scratch
COPY --from=server /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=server /calendrier /calendrier
USER 65534:65534
EXPOSE 8080
ENTRYPOINT ["/calendrier"]
